import { randomUUID } from 'node:crypto';
import { loyaltyExpiredEventV1PayloadSchema } from '@fideleo/contracts';
import { createLedgerEntry, type LoyaltyUnit } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PostgresLoyaltyExpirationProcessor,
  PostgresLoyaltyHoldGateway,
  PostgresLoyaltyReconciler,
} from './loyalty-fifo';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid33-db-${randomUUID().slice(0, 8)}`;
const base = new Date('2030-01-01T00:00:00.000Z');

interface SeededAccount {
  accountId: string;
  customerId: string;
  membershipId: string;
}

describe('PostgreSQL FIFO lots, holds, expiration and reconciliation', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const workerPool = new Pool({ connectionString: workerUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const ledger = new PostgresLoyaltyLedgerRepository(runtimePool);
  const concurrentLedger = new PostgresLoyaltyLedgerRepository(concurrencyPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();

  beforeAll(async () => {
    for (const [tenantId, programId, suffix] of [
      [tenantA, programA, 'a'],
      [tenantB, programB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [
          tenantId,
          `FID-33 tenant ${suffix}`,
          `${prefix}-${suffix}`,
          { primaryColor: '#123ABC' },
          base,
        ],
      );
      await ownerPool.query(
        `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
        [programId, tenantId, `${prefix}-program-${suffix}`, base],
      );
    }
  });

  afterAll(async () => {
    await Promise.all([
      runtimePool.end(),
      concurrencyPool.end(),
      workerPool.end(),
      ownerPool.end(),
    ]);
  });

  async function seedAccount(
    unit: LoyaltyUnit = 'POINTS',
    tenantId = tenantA,
    programId = tenantId === tenantA ? programA : programB,
  ): Promise<SeededAccount> {
    const customerId = randomUUID();
    const membershipId = randomUUID();
    const accountId = randomUUID();
    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at, status,
         created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
      [customerId, `${prefix}-${customerId}`, `${customerId}@example.test`, base],
    );
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
      [membershipId, tenantId, customerId, base],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_account (
         id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, 0, 0, $6, $6)`,
      [accountId, tenantId, membershipId, programId, unit, base],
    );
    return { accountId, customerId, membershipId };
  }

  async function post(input: {
    accountId: string;
    kind: 'CREDIT' | 'DEBIT';
    quantity: bigint;
    sourceKey?: string;
    at?: Date;
    tenantId?: string;
    selected?: PostgresLoyaltyLedgerRepository;
  }) {
    const at = input.at ?? new Date(base.getTime() + 1_000);
    const tenantId = input.tenantId ?? tenantA;
    return (input.selected ?? ledger).transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId: input.accountId,
          entryKind: input.kind,
          quantity: input.quantity,
          sourceKey: input.sourceKey ?? `${prefix}:${randomUUID()}`,
          occurredAt: at,
          recordedAt: at,
        }),
      ),
    );
  }

  async function seedLot(input: {
    accountId: string;
    quantity: bigint;
    expiresAt: Date | null;
    createdAt: Date;
    lotId?: string;
    tenantId?: string;
  }) {
    const tenantId = input.tenantId ?? tenantA;
    const lotId = input.lotId ?? randomUUID();
    const creditId = randomUUID();
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO ledger_entry (
           id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
         ) VALUES ($1, $2, $3, 'CREDIT', $4, $5, $6, $6)`,
        [
          creditId,
          tenantId,
          input.accountId,
          input.quantity.toString(),
          `${prefix}:${creditId}`,
          input.createdAt,
        ],
      );
      await client.query(
        `INSERT INTO point_lot (
           id, tenant_id, account_id, credit_entry_id, granted_quantity, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          lotId,
          tenantId,
          input.accountId,
          creditId,
          input.quantity.toString(),
          input.expiresAt,
          input.createdAt,
        ],
      );
      await client.query(
        `UPDATE loyalty_account
         SET balance = balance + $3::bigint, version = version + 1, updated_at = GREATEST(updated_at, $4)
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, input.accountId, input.quantity.toString(), input.createdAt],
      );
      await client.query('COMMIT');
      return { lotId, creditId };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  it('creates exactly one immutable lot for replayed POINTS and VISITS credits', async () => {
    for (const [unit, tenantId] of [
      ['POINTS', tenantA],
      ['VISITS', tenantB],
    ] as const) {
      const { accountId } = await seedAccount(unit, tenantId);
      const at = new Date(base.getTime() + 10_000);
      const sourceKey = `${prefix}:${unit.toLowerCase()}-credit`;
      const first = await post({
        accountId,
        kind: 'CREDIT',
        quantity: unit === 'POINTS' ? 10n : 1n,
        sourceKey,
        at,
        tenantId,
      });
      const replay = await post({
        accountId,
        kind: 'CREDIT',
        quantity: unit === 'POINTS' ? 10n : 1n,
        sourceKey,
        at,
        tenantId,
      });
      expect(replay.entry.id).toBe(first.entry.id);
      const lots = await ownerPool.query<{ count: string; expires_at: Date | null }>(
        `SELECT count(*)::text AS count, max(expires_at) AS expires_at
         FROM point_lot WHERE tenant_id = $1 AND account_id = $2`,
        [tenantId, accountId],
      );
      expect(lots.rows[0]).toEqual({ count: '1', expires_at: null });
    }
  });

  it('allocates ordinary debits completely by expires_at, created_at, then UUID', async () => {
    const { accountId } = await seedAccount();
    const [earlyId, laterId, noExpiryId] = [randomUUID(), randomUUID(), randomUUID()].sort() as [
      string,
      string,
      string,
    ];
    await seedLot({
      accountId,
      quantity: 3n,
      expiresAt: new Date('2030-02-01T00:00:00Z'),
      createdAt: new Date('2030-01-01T00:00:01Z'),
      lotId: laterId,
    });
    await seedLot({
      accountId,
      quantity: 4n,
      expiresAt: new Date('2030-02-01T00:00:00Z'),
      createdAt: new Date('2030-01-01T00:00:01Z'),
      lotId: earlyId,
    });
    await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date('2030-01-01T00:00:00Z'),
      lotId: noExpiryId,
    });
    const debit = await post({
      accountId,
      kind: 'DEBIT',
      quantity: -8n,
      at: new Date('2030-01-10T00:00:00Z'),
    });
    const allocations = await ownerPool.query<{ point_lot_id: string; quantity: string }>(
      `SELECT point_lot_id, quantity::text AS quantity FROM ledger_allocation
       WHERE debit_entry_id = $1 ORDER BY point_lot_id`,
      [debit.entry.id],
    );
    expect(allocations.rows).toEqual([
      { point_lot_id: earlyId, quantity: '4' },
      { point_lot_id: laterId, quantity: '3' },
      { point_lot_id: noExpiryId, quantity: '1' },
    ]);
    expect(debit.balance).toBe(4n);
  });

  it('allocates a replay-safe multi-lot hold, reports position, and releases it', async () => {
    const { accountId } = await seedAccount();
    await seedLot({ accountId, quantity: 3n, expiresAt: null, createdAt: base });
    await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const now = new Date('2030-01-02T00:00:00Z');
    const expiresAt = new Date('2030-01-03T00:00:00Z');
    const gateway = new PostgresLoyaltyHoldGateway(runtimePool, () => now);
    const input = {
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:hold-multi`,
      quantity: 6n,
      expiresAt,
    };
    const first = await gateway.create(input);
    const replay = await gateway.create(input);
    expect(replay.id).toBe(first.id);
    expect(await gateway.position(tenantA, accountId, new Date(expiresAt.getTime() - 1))).toEqual({
      balance: 8n,
      activeHolds: 6n,
      available: 2n,
      debt: 0n,
    });
    const allocations = await ownerPool.query<{ quantity: string }>(
      `SELECT quantity::text AS quantity FROM loyalty_hold_allocation
       WHERE hold_id = $1 ORDER BY created_at, id`,
      [first.id],
    );
    expect(allocations.rows.map(({ quantity }) => quantity)).toEqual(['3', '3']);
    await expect(gateway.create({ ...input, quantity: 5n })).rejects.toMatchObject({
      code: 'LOYALTY_FIFO_HOLD_SOURCE_CONFLICT',
    });
    expect((await gateway.release(tenantA, first.id)).status).toBe('RELEASED');
    expect(await gateway.position(tenantA, accountId)).toEqual({
      balance: 8n,
      activeHolds: 0n,
      available: 8n,
      debt: 0n,
    });
  });

  it('expires a free slice, protects a hold until the exact boundary, then expires the remainder once', async () => {
    const { accountId } = await seedAccount();
    const lotExpiry = new Date('2030-01-02T00:00:00Z');
    const holdExpiry = new Date('2030-01-03T00:00:00Z');
    const { lotId } = await seedLot({
      accountId,
      quantity: 10n,
      expiresAt: lotExpiry,
      createdAt: base,
    });
    const holdGateway = new PostgresLoyaltyHoldGateway(
      runtimePool,
      () => new Date(lotExpiry.getTime() - 1),
    );
    await holdGateway.create({
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:expiry-hold`,
      quantity: 4n,
      expiresAt: holdExpiry,
    });
    const processor = new PostgresLoyaltyExpirationProcessor(workerPool);
    expect(await processor.processDue(lotExpiry, 10)).toMatchObject({ expirationTranches: 1 });
    expect(
      await holdGateway.position(tenantA, accountId, new Date(holdExpiry.getTime() - 1)),
    ).toEqual({ balance: 4n, activeHolds: 4n, available: 0n, debt: 0n });
    expect(await holdGateway.position(tenantA, accountId, holdExpiry)).toEqual({
      balance: 4n,
      activeHolds: 0n,
      available: 4n,
      debt: 0n,
    });
    expect(await processor.processDue(holdExpiry, 10)).toMatchObject({ expirationTranches: 1 });
    expect(await processor.processDue(holdExpiry, 10)).toMatchObject({ expirationTranches: 0 });
    const state = await ownerPool.query<{
      debits: string;
      allocated: string;
      events: string;
      balance: string;
      keys: string[];
    }>(
      `SELECT
         (SELECT count(*) FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%')::text AS debits,
         (SELECT COALESCE(sum(quantity), 0)::text FROM ledger_allocation
            WHERE account_id = $1 AND point_lot_id = $2) AS allocated,
         (SELECT count(*) FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired')::text AS events,
         (SELECT balance::text FROM loyalty_account WHERE id = $1) AS balance,
         (SELECT array_agg(source_key ORDER BY source_key) FROM ledger_entry
            WHERE account_id = $1 AND source_key LIKE 'expiration:%') AS keys`,
      [accountId, lotId],
    );
    expect(state.rows[0]).toMatchObject({
      debits: '2',
      allocated: '10',
      events: '2',
      balance: '0',
      keys: [`expiration:${lotId}:0`, `expiration:${lotId}:6`],
    });
    const events = await ownerPool.query<{ payload: unknown }>(
      `SELECT payload FROM outbox_event
       WHERE aggregate_id = $1 AND event_type = 'loyalty.expired'
       ORDER BY aggregate_version`,
      [lotId],
    );
    expect(
      events.rows.map(({ payload }) => loyaltyExpiredEventV1PayloadSchema.parse(payload)),
    ).toHaveLength(2);
    expect(
      (
        await ownerPool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM outbox_delivery
           WHERE event_id IN (SELECT id FROM outbox_event WHERE aggregate_id = $1)`,
          [lotId],
        )
      ).rows[0]?.count,
    ).toBe('0');
  });

  it('serializes 12 spends without over-consuming a lot', async () => {
    const { accountId } = await seedAccount();
    const { lotId } = await seedLot({ accountId, quantity: 12n, expiresAt: null, createdAt: base });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        post({
          accountId,
          kind: 'DEBIT',
          quantity: -2n,
          sourceKey: `${prefix}:spend-${accountId}-${index}`,
          at: new Date(base.getTime() + 60_000),
          selected: concurrentLedger,
        }),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(6);
    expect(
      results.filter(
        (result) =>
          result.status === 'rejected' && result.reason.code === 'LOYALTY_INSUFFICIENT_AVAILABLE',
      ),
    ).toHaveLength(6);
    const state = await ownerPool.query<{ allocated: string; balance: string }>(
      `SELECT COALESCE(sum(allocation.quantity), 0)::text AS allocated,
              max(account.balance)::text AS balance
       FROM loyalty_account account
       LEFT JOIN ledger_allocation allocation ON allocation.tenant_id = account.tenant_id
         AND allocation.account_id = account.id AND allocation.point_lot_id = $2
       WHERE account.id = $1`,
      [accountId, lotId],
    );
    expect(state.rows[0]).toEqual({ allocated: '12', balance: '0' });
  }, 20_000);

  it('serializes 12 holds without double reservation', async () => {
    const { accountId } = await seedAccount();
    const { lotId } = await seedLot({ accountId, quantity: 12n, expiresAt: null, createdAt: base });
    const gateway = new PostgresLoyaltyHoldGateway(
      concurrencyPool,
      () => new Date(base.getTime() + 60_000),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        gateway.create({
          tenantId: tenantA,
          accountId,
          sourceKey: `${prefix}:hold-${accountId}-${index}`,
          quantity: 2n,
          expiresAt: new Date(base.getTime() + 120_000),
        }),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(6);
    expect(
      results.filter(
        (result) =>
          result.status === 'rejected' &&
          result.reason.code === 'LOYALTY_FIFO_INSUFFICIENT_AVAILABLE',
      ),
    ).toHaveLength(6);
    const state = await ownerPool.query<{ held: string }>(
      `SELECT COALESCE(sum(quantity), 0)::text AS held FROM loyalty_hold_allocation
       WHERE point_lot_id = $1`,
      [lotId],
    );
    expect(state.rows[0]?.held).toBe('12');
  }, 20_000);

  it('lets only one of 12 workers create an expiration slice and logical event', async () => {
    const { accountId } = await seedAccount();
    const due = new Date('2030-01-02T00:00:00Z');
    const { lotId } = await seedLot({ accountId, quantity: 9n, expiresAt: due, createdAt: base });
    const processor = new PostgresLoyaltyExpirationProcessor(workerPool);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => processor.processDue(due, 1)),
    );
    expect(results.reduce((sum, result) => sum + result.expirationTranches, 0)).toBe(1);
    const state = await ownerPool.query<{ debits: string; allocations: string; events: string }>(
      `SELECT
         (SELECT count(*) FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%')::text AS debits,
         (SELECT count(*) FROM ledger_allocation WHERE account_id = $1
            AND point_lot_id = $2)::text AS allocations,
         (SELECT count(*) FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired')::text AS events`,
      [accountId, lotId],
    );
    expect(state.rows[0]).toEqual({ debits: '1', allocations: '1', events: '1' });
  }, 20_000);

  it('rolls back a pre-commit expiration crash and replays once after commit', async () => {
    const { accountId } = await seedAccount();
    const due = new Date('2040-01-02T00:00:00Z');
    const { lotId } = await seedLot({ accountId, quantity: 7n, expiresAt: due, createdAt: base });
    const client = await workerPool.connect();
    try {
      await client.query('BEGIN');
      const attempted = await client.query<{ expiration_tranches: number }>(
        'SELECT * FROM fideleo_process_loyalty_expirations($1, 100)',
        [due],
      );
      expect(attempted.rows.some(({ expiration_tranches }) => expiration_tranches > 0)).toBe(true);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect(
      (
        await ownerPool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM ledger_entry
           WHERE account_id = $1 AND source_key LIKE 'expiration:%'`,
          [accountId],
        )
      ).rows[0]?.count,
    ).toBe('0');

    const processor = new PostgresLoyaltyExpirationProcessor(workerPool);
    expect(await processor.processDue(due, 100)).toMatchObject({ expirationTranches: 1 });
    expect(await processor.processDue(due, 100)).toMatchObject({ expirationTranches: 0 });
    const committed = await ownerPool.query<{
      debits: string;
      allocations: string;
      events: string;
    }>(
      `SELECT
         (SELECT count(*) FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%')::text AS debits,
         (SELECT count(*) FROM ledger_allocation WHERE point_lot_id = $2)::text AS allocations,
         (SELECT count(*) FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired')::text AS events`,
      [accountId, lotId],
    );
    expect(committed.rows[0]).toEqual({ debits: '1', allocations: '1', events: '1' });
  });

  it('serializes hold creation against expiration without double-using units', async () => {
    const { accountId } = await seedAccount();
    const due = new Date('2041-01-02T00:00:00Z');
    const { lotId } = await seedLot({ accountId, quantity: 10n, expiresAt: due, createdAt: base });
    const holdGateway = new PostgresLoyaltyHoldGateway(
      concurrencyPool,
      () => new Date(due.getTime() - 1),
    );
    const processor = new PostgresLoyaltyExpirationProcessor(workerPool);
    const [holdResult] = await Promise.allSettled([
      holdGateway.create({
        tenantId: tenantA,
        accountId,
        sourceKey: `${prefix}:expiration-race`,
        quantity: 4n,
        expiresAt: new Date(due.getTime() + 60_000),
      }),
      processor.processDue(due, 100),
    ]);
    // A SKIP LOCKED loser is retried by the at-least-once poll loop.
    await processor.processDue(due, 100);
    const state = await ownerPool.query<{ spent: string; held: string }>(
      `SELECT
         (SELECT COALESCE(sum(quantity), 0)::text FROM ledger_allocation
          WHERE point_lot_id = $1) AS spent,
         (SELECT COALESCE(sum(allocation.quantity), 0)::text
          FROM loyalty_hold_allocation allocation
          JOIN loyalty_hold hold ON hold.tenant_id = allocation.tenant_id
            AND hold.id = allocation.hold_id
          WHERE allocation.point_lot_id = $1 AND hold.status = 'ACTIVE'
            AND $2 < hold.expires_at) AS held`,
      [lotId, due],
    );
    expect(BigInt(state.rows[0]!.spent) + BigInt(state.rows[0]!.held)).toBeLessThanOrEqual(10n);
    if (holdResult.status === 'fulfilled') {
      expect(state.rows[0]).toEqual({ spent: '6', held: '4' });
    } else {
      expect(holdResult.reason).toMatchObject({ code: 'LOYALTY_FIFO_INSUFFICIENT_AVAILABLE' });
      expect(state.rows[0]).toEqual({ spent: '10', held: '0' });
    }
  });

  it('reconstructs missing deterministic projections without changing ledger history', async () => {
    const { accountId } = await seedAccount();
    const creditId = randomUUID();
    const debitId = randomUUID();
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      // Simulate a damaged projection produced outside the supported runtime paths. Ops repair is
      // the only supported recovery; normal app/worker roles cannot bypass these triggers.
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(
        `INSERT INTO ledger_entry VALUES
           ($1, $3, $4, 'CREDIT', 10, $5, $7, $7),
           ($2, $3, $4, 'DEBIT', -6, $6, $8, $8)`,
        [
          creditId,
          debitId,
          tenantA,
          accountId,
          `${prefix}:reconcile-credit`,
          `${prefix}:reconcile-debit`,
          new Date(base.getTime() + 1_000),
          new Date(base.getTime() + 2_000),
        ],
      );
      await client.query(
        `UPDATE loyalty_account SET balance = 4, version = version + 2, updated_at = $2 WHERE id = $1`,
        [accountId, new Date(base.getTime() + 2_000)],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    expect(
      await reconciler.reconcile(tenantA, accountId, new Date(base.getTime() + 3_000)),
    ).toEqual({
      balance: 4n,
      available: 4n,
      debt: 0n,
      createdLots: 1,
      createdAllocations: 1,
    });
    expect(
      await reconciler.reconcile(tenantA, accountId, new Date(base.getTime() + 4_000)),
    ).toEqual({
      balance: 4n,
      available: 4n,
      debt: 0n,
      createdLots: 0,
      createdAllocations: 0,
    });
    const history = await ownerPool.query<{ entries: string; balance: string; remaining: string }>(
      `SELECT
         (SELECT count(*) FROM ledger_entry WHERE account_id = $1)::text AS entries,
         (SELECT balance::text FROM loyalty_account WHERE id = $1) AS balance,
         (SELECT (sum(lot.granted_quantity) - COALESCE(sum(a.quantity), 0))::text
          FROM point_lot lot LEFT JOIN ledger_allocation a ON a.point_lot_id = lot.id
          WHERE lot.account_id = $1) AS remaining`,
      [accountId],
    );
    expect(history.rows[0]).toEqual({ entries: '2', balance: '4', remaining: '4' });
  });

  it('refuses a contradictory historical allocation instead of rewriting it', async () => {
    const { accountId } = await seedAccount();
    const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    const second = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const debit = await post({
      accountId,
      kind: 'DEBIT',
      quantity: -5n,
      at: new Date(base.getTime() + 2),
    });
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(
        `INSERT INTO ledger_allocation (
           id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
         ) VALUES ($1, $2, $3, $4, $5, 1, $6)`,
        [
          randomUUID(),
          tenantA,
          accountId,
          debit.entry.id,
          second.lotId,
          new Date(base.getTime() + 3),
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    expect(first.lotId).not.toBe(second.lotId);
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(base.getTime() + 4),
      ),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION' });
  });

  it('enforces runtime mutation denial, tenant isolation, Customer+Tenant denial and pool cleanup', async () => {
    const accountA = await seedAccount();
    const accountB = await seedAccount('POINTS', tenantB);
    await post({ accountId: accountA.accountId, kind: 'CREDIT', quantity: 1n });
    await post({
      accountId: accountB.accountId,
      kind: 'CREDIT',
      quantity: 1n,
      tenantId: tenantB,
    });
    expect((await runtimePool.query('SELECT id FROM point_lot')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      expect(
        (await client.query('SELECT id FROM point_lot WHERE account_id = $1', [accountA.accountId]))
          .rows,
      ).toHaveLength(1);
      await expect(client.query('DELETE FROM point_lot')).rejects.toMatchObject({ code: '42501' });
    });
    for (const table of [
      'point_lot',
      'ledger_allocation',
      'loyalty_hold',
      'loyalty_hold_allocation',
    ]) {
      await expect(
        withTenantTransaction(runtimePool, tenantA, (client) =>
          client.query(`INSERT INTO ${table} DEFAULT VALUES`),
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        withTenantTransaction(runtimePool, tenantA, (client) =>
          client.query(`UPDATE ${table} SET created_at = created_at`),
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(runtimePool.query(`TRUNCATE ${table}`)).rejects.toMatchObject({ code: '42501' });
    }
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      expect(
        (
          await client.query<{ account_id: string }>(
            'SELECT account_id FROM point_lot WHERE account_id = ANY($1::uuid[]) ORDER BY account_id',
            [[accountA.accountId, accountB.accountId]],
          )
        ).rows,
      ).toEqual([{ account_id: accountB.accountId }]);
    });
    await expect(
      new PostgresLoyaltyHoldGateway(runtimePool).position(tenantA, accountB.accountId),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_ACCOUNT_NOT_FOUND' });
    await withCustomerTenantTransaction(
      runtimePool,
      accountA.customerId,
      tenantA,
      async (client) => {
        expect((await client.query('SELECT id FROM point_lot')).rows).toEqual([]);
        await expect(
          client.query('SELECT * FROM fideleo_loyalty_position($1, $2, now())', [
            tenantA,
            accountA.accountId,
          ]),
        ).rejects.toMatchObject({ code: '42501' });
      },
    );

    const foreignCredit = await ownerPool.query<{ id: string }>(
      `SELECT id FROM ledger_entry WHERE tenant_id = $1 AND account_id = $2
       AND entry_kind = 'CREDIT' LIMIT 1`,
      [tenantB, accountB.accountId],
    );
    await expect(
      ownerPool.query(
        `INSERT INTO point_lot (
           id, tenant_id, account_id, credit_entry_id, granted_quantity, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, 1, NULL, $5)`,
        [randomUUID(), tenantA, accountB.accountId, foreignCredit.rows[0]!.id, base],
      ),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(workerPool.query('SELECT id FROM point_lot')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (transaction) =>
        transaction.query('SELECT * FROM fideleo_process_loyalty_expirations(now(), 1)'),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      workerPool.query('SELECT * FROM fideleo_create_loyalty_hold($1,$2,$3,$4,$5,$6,$7)', [
        tenantA,
        randomUUID(),
        accountA.accountId,
        `${prefix}:forbidden-worker-hold`,
        1,
        new Date(base.getTime() + 10_000),
        base,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtimePool, tenantA, (transaction) =>
        transaction.query('SELECT * FROM fideleo_reconcile_loyalty_account($1,$2,now())', [
          tenantA,
          accountA.accountId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      post({
        accountId: accountA.accountId,
        kind: 'DEBIT',
        quantity: -1n,
        sourceKey: `expiration:${randomUUID()}:0`,
        at: new Date(base.getTime() + 5_000),
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_ENTRY_INVALID' });

    const roles = await ownerPool.query<{
      rolname: string;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(
      `SELECT rolname, rolbypassrls, rolsuper FROM pg_roles
       WHERE rolname = ANY($1::text[]) ORDER BY rolname`,
      [['fideleo_app', 'fideleo_worker']],
    );
    expect(roles.rows).toEqual([
      { rolname: 'fideleo_app', rolbypassrls: false, rolsuper: false },
      { rolname: 'fideleo_worker', rolbypassrls: false, rolsuper: false },
    ]);

    const client = await runtimePool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await client.query('SELECT id FROM point_lot');
      await client.query('ROLLBACK');
      expect((await client.query('SELECT id FROM point_lot')).rows).toEqual([]);
    } finally {
      client.release();
    }
  });
});
