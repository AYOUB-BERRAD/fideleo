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
  const storeA = randomUUID();
  const storeB = randomUUID();
  let activityVersion = 1_000;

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
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, google_review_url, hours,
           brand_config, version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, $4, 'UTC', 'ACTIVE', NULL, $5, NULL, 1, $6, $6, NULL)`,
        [
          tenantId === tenantA ? storeA : storeB,
          tenantId,
          `FID-33 store ${suffix}`,
          `${prefix}-store-${suffix}`,
          Object.fromEntries(
            ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(
              (day) => [day, []],
            ),
          ),
          base,
        ],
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
    entryId?: string;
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
          id: input.entryId ?? randomUUID(),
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
        `INSERT INTO loyalty_fifo_operation (
           id, tenant_id, account_id, sequence, operation_kind, resource_id,
           occurred_at, recorded_at, created_at
         )
         SELECT $1, $2, $3, COALESCE(max(sequence), 0) + 1, 'CREDIT', $4, $5, $5, $5
         FROM loyalty_fifo_operation WHERE tenant_id = $2 AND account_id = $3`,
        [randomUUID(), tenantId, input.accountId, creditId, input.createdAt],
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

  async function seedActivityLot(input: {
    accountId: string;
    membershipId: string;
    quantity: bigint;
    expiresAfterDays: number;
    occurredAt: Date;
    recordedAt: Date;
    lotId?: string;
  }) {
    const lotId = input.lotId ?? randomUUID();
    const activityId = randomUUID();
    const creditId = randomUUID();
    const versionId = randomUUID();
    const expiresAt = new Date(
      input.occurredAt.getTime() + input.expiresAfterDays * 24 * 60 * 60 * 1_000,
    );
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(
        `INSERT INTO program_version (
           id, tenant_id, program_id, version, mode, status, timezone, effective_from,
           expires_after_days, created_at, updated_at, published_at, retired_at
         ) VALUES ($1, $2, $3, $4, 'POINTS', 'DRAFT', 'UTC', $5, $6, $5, $5, NULL, NULL)`,
        [versionId, tenantA, programA, activityVersion++, input.occurredAt, input.expiresAfterDays],
      );
      await client.query(
        `INSERT INTO activity (
           id, tenant_id, membership_id, store_id, program_version_id, kind, source, source_ref,
           occurred_at, received_at, status, observed_minor, currency, unit, earned_quantity
         ) VALUES ($1, $2, $3, $4, $5, 'VISIT', 'STAFF', $6, $7, $8,
           'ACCEPTED', NULL, NULL, 'POINTS', $9)`,
        [
          activityId,
          tenantA,
          input.membershipId,
          storeA,
          versionId,
          `${prefix}:activity:${activityId}`,
          input.occurredAt,
          input.recordedAt,
          input.quantity.toString(),
        ],
      );
      await client.query(
        `INSERT INTO ledger_entry (
           id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
         ) VALUES ($1, $2, $3, 'CREDIT', $4, $5, $6, $7)`,
        [
          creditId,
          tenantA,
          input.accountId,
          input.quantity.toString(),
          `activity:${activityId}`,
          input.occurredAt,
          input.recordedAt,
        ],
      );
      await client.query(
        `INSERT INTO point_lot (
           id, tenant_id, account_id, credit_entry_id, granted_quantity, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          lotId,
          tenantA,
          input.accountId,
          creditId,
          input.quantity.toString(),
          expiresAt,
          input.recordedAt,
        ],
      );
      await client.query(
        `INSERT INTO loyalty_fifo_operation (
           id, tenant_id, account_id, sequence, operation_kind, resource_id,
           occurred_at, recorded_at, created_at
         )
         SELECT $1, $2, $3, COALESCE(max(sequence), 0) + 1, 'CREDIT', $4, $5, $6, $6
         FROM loyalty_fifo_operation WHERE tenant_id = $2 AND account_id = $3`,
        [randomUUID(), tenantA, input.accountId, creditId, input.occurredAt, input.recordedAt],
      );
      await client.query(
        `UPDATE loyalty_account SET balance = balance + $3::bigint,
           version = version + 1, updated_at = GREATEST(updated_at, $4)
         WHERE tenant_id = $1 AND id = $2`,
        [tenantA, input.accountId, input.quantity.toString(), input.recordedAt],
      );
      await client.query('COMMIT');
      return { activityId, creditId, lotId, expiresAt };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function replaceDebitProjection(input: {
    accountId: string;
    debitEntryId: string;
    pointLotId: string;
    quantity: bigint;
    createdAt: Date;
  }): Promise<void> {
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query('DELETE FROM ledger_allocation WHERE debit_entry_id = $1', [
        input.debitEntryId,
      ]);
      await client.query(
        `INSERT INTO ledger_allocation (
           id, tenant_id, account_id, debit_entry_id, point_lot_id, quantity, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          randomUUID(),
          tenantA,
          input.accountId,
          input.debitEntryId,
          input.pointLotId,
          input.quantity.toString(),
          input.createdAt,
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function replaceHoldProjection(input: {
    accountId: string;
    holdId: string;
    pointLotId: string;
    quantity: bigint;
    createdAt: Date;
  }): Promise<void> {
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query('DELETE FROM loyalty_hold_allocation WHERE hold_id = $1', [input.holdId]);
      await client.query(
        `INSERT INTO loyalty_hold_allocation (
           id, tenant_id, account_id, hold_id, point_lot_id, quantity, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          randomUUID(),
          tenantA,
          input.accountId,
          input.holdId,
          input.pointLotId,
          input.quantity.toString(),
          input.createdAt,
        ],
      );
      await client.query('COMMIT');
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
      const lots = await ownerPool.query<{
        count: string;
        expires_at: Date | null;
        operations: string;
      }>(
        `SELECT count(*)::text AS count, max(expires_at) AS expires_at,
           (SELECT count(*)::text FROM loyalty_fifo_operation operation
            WHERE operation.tenant_id = $1 AND operation.account_id = $2) AS operations
         FROM point_lot WHERE tenant_id = $1 AND account_id = $2`,
        [tenantId, accountId],
      );
      expect(lots.rows[0]).toEqual({ count: '1', expires_at: null, operations: '1' });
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
    const { accountId, membershipId } = await seedAccount();
    const lotExpiry = new Date('2030-01-02T00:00:00Z');
    const holdExpiry = new Date('2030-01-03T00:00:00Z');
    const { lotId } = await seedActivityLot({
      accountId,
      membershipId,
      quantity: 10n,
      expiresAfterDays: 1,
      occurredAt: base,
      recordedAt: base,
    });
    const holdGateway = new PostgresLoyaltyHoldGateway(
      runtimePool,
      () => new Date(lotExpiry.getTime() - 1),
    );
    const holdInput = {
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:expiry-hold`,
      quantity: 4n,
      expiresAt: holdExpiry,
    };
    const hold = await holdGateway.create(holdInput);
    const processor = new PostgresLoyaltyExpirationProcessor(workerPool);
    expect(await processor.processDue(lotExpiry, 10)).toMatchObject({ expirationTranches: 1 });
    expect(
      await holdGateway.position(tenantA, accountId, new Date(holdExpiry.getTime() - 1)),
    ).toEqual({ balance: 4n, activeHolds: 4n, available: 0n, debt: 0n });
    expect(await holdGateway.position(tenantA, accountId, holdExpiry)).toEqual({
      balance: 0n,
      activeHolds: 0n,
      available: 0n,
      debt: 0n,
    });
    const expiredReplay = await new PostgresLoyaltyHoldGateway(
      runtimePool,
      () => holdExpiry,
    ).create(holdInput);
    expect(expiredReplay).toMatchObject({ id: hold.id, status: 'EXPIRED' });
    expect(await processor.processDue(holdExpiry, 10)).toMatchObject({ expirationTranches: 0 });
    const state = await ownerPool.query<{
      debits: string;
      allocated: string;
      allocations: string;
      hold_allocations: string;
      events: string;
      hold_expirations: string;
      balance: string;
      keys: string[];
    }>(
      `SELECT
         (SELECT count(*) FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%')::text AS debits,
         (SELECT COALESCE(sum(quantity), 0)::text FROM ledger_allocation
            WHERE account_id = $1 AND point_lot_id = $2) AS allocated,
         (SELECT count(*)::text FROM ledger_allocation
            WHERE account_id = $1 AND point_lot_id = $2) AS allocations,
         (SELECT count(*)::text FROM loyalty_hold_allocation
            WHERE hold_id = $3) AS hold_allocations,
         (SELECT count(*) FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired')::text AS events,
         (SELECT count(*)::text FROM loyalty_fifo_operation
            WHERE resource_id = $3 AND operation_kind = 'HOLD_EXPIRE') AS hold_expirations,
         (SELECT balance::text FROM loyalty_account WHERE id = $1) AS balance,
         (SELECT array_agg(source_key ORDER BY source_key) FROM ledger_entry
            WHERE account_id = $1 AND source_key LIKE 'expiration:%') AS keys`,
      [accountId, lotId, hold.id],
    );
    expect(state.rows[0]).toMatchObject({
      debits: '2',
      allocated: '10',
      allocations: '2',
      hold_allocations: '1',
      events: '2',
      hold_expirations: '1',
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
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    await expect(reconciler.reconcile(tenantA, accountId, holdExpiry)).resolves.toMatchObject({
      balance: 0n,
      available: 0n,
      debt: 0n,
    });
    await expect(
      reconciler.reconcile(tenantA, accountId, new Date(holdExpiry.getTime() + 1)),
    ).resolves.toMatchObject({ balance: 0n, available: 0n, debt: 0n });
    expect(
      (
        await ownerPool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM loyalty_fifo_operation
           WHERE resource_id = $1 AND operation_kind = 'HOLD_EXPIRE'`,
          [hold.id],
        )
      ).rows[0]?.count,
    ).toBe('1');
  });

  it('settles an already expired lot from the canonical position exactly once without a worker', async () => {
    const { accountId } = await seedAccount();
    const due = new Date('2031-01-02T00:00:00Z');
    const { lotId } = await seedLot({ accountId, quantity: 8n, expiresAt: due, createdAt: base });
    const gateway = new PostgresLoyaltyHoldGateway(runtimePool, () => due);

    const expected = { balance: 0n, activeHolds: 0n, available: 0n, debt: 0n };
    expect(await gateway.position(tenantA, accountId)).toEqual(expected);
    expect(await gateway.position(tenantA, accountId)).toEqual(expected);
    expect(
      await new PostgresLoyaltyExpirationProcessor(workerPool).processDue(due, 100),
    ).toMatchObject({ expirationTranches: 0 });

    const state = await ownerPool.query<{ debits: string; allocations: string; events: string }>(
      `SELECT
         (SELECT count(*)::text FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%') AS debits,
         (SELECT count(*)::text FROM ledger_allocation WHERE point_lot_id = $2) AS allocations,
         (SELECT count(*)::text FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired') AS events`,
      [accountId, lotId],
    );
    expect(state.rows[0]).toEqual({ debits: '1', allocations: '1', events: '1' });
  });

  it('settles due activity lots before returning a reconciled position', async () => {
    const { accountId, membershipId } = await seedAccount();
    const occurredAt = new Date('2031-02-01T00:00:00Z');
    const lot = await seedActivityLot({
      accountId,
      membershipId,
      quantity: 6n,
      expiresAfterDays: 1,
      occurredAt,
      recordedAt: occurredAt,
    });
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    const expected = {
      balance: 0n,
      available: 0n,
      debt: 0n,
      createdLots: 0,
      createdAllocations: 0,
    };
    expect(await reconciler.reconcile(tenantA, accountId, lot.expiresAt)).toEqual(expected);
    expect(await reconciler.reconcile(tenantA, accountId, lot.expiresAt)).toEqual(expected);
    const state = await ownerPool.query<{ debits: string; allocations: string; events: string }>(
      `SELECT
         (SELECT count(*)::text FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%') AS debits,
         (SELECT count(*)::text FROM ledger_allocation WHERE point_lot_id = $2) AS allocations,
         (SELECT count(*)::text FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired') AS events`,
      [accountId, lot.lotId],
    );
    expect(state.rows[0]).toEqual({ debits: '1', allocations: '1', events: '1' });
  });

  it('serializes canonical positions with workers and rejects a null position timestamp', async () => {
    const { accountId } = await seedAccount();
    const due = new Date('2032-01-02T00:00:00Z');
    const { lotId } = await seedLot({ accountId, quantity: 11n, expiresAt: due, createdAt: base });
    const gateway = new PostgresLoyaltyHoldGateway(concurrencyPool, () => due);
    const processor = new PostgresLoyaltyExpirationProcessor(workerPool);

    const results = await Promise.all([
      ...Array.from({ length: 6 }, async () => ({
        kind: 'position' as const,
        value: await gateway.position(tenantA, accountId),
      })),
      ...Array.from({ length: 6 }, async () => ({
        kind: 'worker' as const,
        value: await processor.processDue(due, 1),
      })),
    ]);
    expect(
      results.filter((result) => result.kind === 'position').map((result) => result.value),
    ).toEqual(
      Array.from({ length: 6 }, () => ({
        balance: 0n,
        activeHolds: 0n,
        available: 0n,
        debt: 0n,
      })),
    );
    const state = await ownerPool.query<{ debits: string; allocations: string; events: string }>(
      `SELECT
         (SELECT count(*)::text FROM ledger_entry WHERE account_id = $1
            AND source_key LIKE 'expiration:%') AS debits,
         (SELECT count(*)::text FROM ledger_allocation WHERE point_lot_id = $2) AS allocations,
         (SELECT count(*)::text FROM outbox_event WHERE aggregate_id = $2
            AND event_type = 'loyalty.expired') AS events`,
      [accountId, lotId],
    );
    expect(state.rows[0]).toEqual({ debits: '1', allocations: '1', events: '1' });

    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('SELECT * FROM fideleo_loyalty_position($1, $2, NULL)', [tenantA, accountId]),
      ),
    ).rejects.toMatchObject({ code: 'P3308' });
  }, 20_000);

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

  it('physically refuses an ordinary debit that would make the account balance negative', async () => {
    const { accountId } = await seedAccount();
    await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    await ownerPool.query('UPDATE loyalty_account SET balance = 0 WHERE id = $1', [accountId]);
    await expect(
      post({
        accountId,
        kind: 'DEBIT',
        quantity: -1n,
        sourceKey: `${prefix}:physical-debt-defense:${accountId}`,
        at: new Date(base.getTime() + 60_000),
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_INSUFFICIENT_AVAILABLE' });
    const state = await ownerPool.query<{ balance: string; debits: string }>(
      `SELECT account.balance::text AS balance,
         (SELECT count(*)::text FROM ledger_entry entry
          WHERE entry.account_id = account.id AND entry.entry_kind = 'DEBIT') AS debits
       FROM loyalty_account account WHERE account.id = $1`,
      [accountId],
    );
    expect(state.rows[0]).toEqual({ balance: '0', debits: '0' });
  });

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

  it('reconciles same-timestamp debits by persisted lock order instead of UUID order', async () => {
    const { accountId } = await seedAccount();
    const firstLot = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    const secondLot = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const [lowId, highId] = [randomUUID(), randomUUID()].sort() as [string, string];
    const at = new Date(base.getTime() + 5_000);
    const high = await post({
      accountId,
      entryId: highId,
      kind: 'DEBIT',
      quantity: -5n,
      sourceKey: `${prefix}:same-time-high:${accountId}`,
      at,
    });
    const low = await post({
      accountId,
      entryId: lowId,
      kind: 'DEBIT',
      quantity: -5n,
      sourceKey: `${prefix}:same-time-low:${accountId}`,
      at,
    });
    const allocations = await ownerPool.query<{ debit_entry_id: string; point_lot_id: string }>(
      `SELECT debit_entry_id, point_lot_id FROM ledger_allocation
       WHERE debit_entry_id = ANY($1::uuid[]) ORDER BY debit_entry_id`,
      [[high.entry.id, low.entry.id]],
    );
    expect(allocations.rows).toEqual([
      { debit_entry_id: lowId, point_lot_id: secondLot.lotId },
      { debit_entry_id: highId, point_lot_id: firstLot.lotId },
    ]);
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    const expected = {
      balance: 0n,
      available: 0n,
      debt: 0n,
      createdLots: 0,
      createdAllocations: 0,
    };
    expect(await reconciler.reconcile(tenantA, accountId, new Date(at.getTime() + 1))).toEqual(
      expected,
    );
    expect(await reconciler.reconcile(tenantA, accountId, new Date(at.getTime() + 2))).toEqual(
      expected,
    );
  });

  it('reconciles same-timestamp credit then debit even when UUID order is inverse', async () => {
    const { accountId } = await seedAccount();
    const [lowId, highId] = [randomUUID(), randomUUID()].sort() as [string, string];
    const at = new Date(base.getTime() + 6_000);
    await post({
      accountId,
      entryId: highId,
      kind: 'CREDIT',
      quantity: 5n,
      sourceKey: `${prefix}:same-time-credit:${accountId}`,
      at,
    });
    await post({
      accountId,
      entryId: lowId,
      kind: 'DEBIT',
      quantity: -5n,
      sourceKey: `${prefix}:same-time-debit:${accountId}`,
      at,
    });
    const operations = await ownerPool.query<{ resource_id: string; sequence: string }>(
      `SELECT resource_id, sequence::text FROM loyalty_fifo_operation
       WHERE account_id = $1 ORDER BY sequence`,
      [accountId],
    );
    expect(operations.rows).toEqual([
      { resource_id: highId, sequence: '1' },
      { resource_id: lowId, sequence: '2' },
    ]);
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(at.getTime() + 1),
      ),
    ).resolves.toMatchObject({ balance: 0n, createdLots: 0, createdAllocations: 0 });
  });

  it('accepts both real same-timestamp serialization orders between a hold and a debit', async () => {
    const at = new Date(base.getTime() + 7_000);
    for (const holdFirst of [true, false]) {
      const { accountId } = await seedAccount();
      const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
      const second = await seedLot({
        accountId,
        quantity: 5n,
        expiresAt: null,
        createdAt: new Date(base.getTime() + 1),
      });
      const gateway = new PostgresLoyaltyHoldGateway(concurrencyPool, () => at);
      const createHold = () =>
        gateway.create({
          tenantId: tenantA,
          accountId,
          sourceKey: `${prefix}:same-time-hold:${holdFirst}:${accountId}`,
          quantity: 4n,
          expiresAt: new Date(at.getTime() + 60_000),
        });
      const createDebit = () =>
        post({
          accountId,
          kind: 'DEBIT',
          quantity: -6n,
          sourceKey: `${prefix}:same-time-spend:${holdFirst}:${accountId}`,
          at,
          selected: concurrentLedger,
        });
      const hold = holdFirst ? await createHold() : undefined;
      const debit = await createDebit();
      const finalHold = hold ?? (await createHold());
      const ledgerProjection = await ownerPool.query<{ point_lot_id: string; quantity: string }>(
        `SELECT allocation.point_lot_id, allocation.quantity::text
         FROM ledger_allocation allocation
         JOIN point_lot lot ON lot.id = allocation.point_lot_id
         WHERE allocation.debit_entry_id = $1 ORDER BY lot.created_at, lot.id`,
        [debit.entry.id],
      );
      const holdProjection = await ownerPool.query<{ point_lot_id: string; quantity: string }>(
        `SELECT allocation.point_lot_id, allocation.quantity::text
         FROM loyalty_hold_allocation allocation
         JOIN point_lot lot ON lot.id = allocation.point_lot_id
         WHERE allocation.hold_id = $1 ORDER BY lot.created_at, lot.id`,
        [finalHold.id],
      );
      if (holdFirst) {
        expect(ledgerProjection.rows).toEqual([
          { point_lot_id: first.lotId, quantity: '1' },
          { point_lot_id: second.lotId, quantity: '5' },
        ]);
        expect(holdProjection.rows).toEqual([{ point_lot_id: first.lotId, quantity: '4' }]);
      } else {
        expect(ledgerProjection.rows).toEqual([
          { point_lot_id: first.lotId, quantity: '5' },
          { point_lot_id: second.lotId, quantity: '1' },
        ]);
        expect(holdProjection.rows).toEqual([{ point_lot_id: second.lotId, quantity: '4' }]);
      }
      await expect(
        new PostgresLoyaltyReconciler(ownerPool).reconcile(
          tenantA,
          accountId,
          new Date(at.getTime() + 1),
        ),
      ).resolves.toMatchObject({ balance: 4n, available: 0n });
    }
  });

  it('reconciles a same-timestamp debit before hold release from the persisted sequence', async () => {
    const { accountId } = await seedAccount();
    const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    const second = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const at = new Date(base.getTime() + 9_000);
    const holdGateway = new PostgresLoyaltyHoldGateway(
      runtimePool,
      () => new Date(at.getTime() - 1),
    );
    const hold = await holdGateway.create({
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:debit-before-release:${accountId}`,
      quantity: 5n,
      expiresAt: new Date(at.getTime() + 60_000),
    });
    const debit = await post({
      accountId,
      kind: 'DEBIT',
      quantity: -5n,
      sourceKey: `${prefix}:debit-before-release-spend:${accountId}`,
      at,
    });
    await new PostgresLoyaltyHoldGateway(runtimePool, () => at).release(tenantA, hold.id);

    const state = await ownerPool.query<{
      point_lot_id: string;
      debit_sequence: string;
      release_sequence: string;
    }>(
      `SELECT allocation.point_lot_id,
         debit_operation.sequence::text AS debit_sequence,
         release_operation.sequence::text AS release_sequence
       FROM ledger_allocation allocation
       JOIN loyalty_fifo_operation debit_operation
         ON debit_operation.resource_id = allocation.debit_entry_id
        AND debit_operation.operation_kind = 'DEBIT'
       JOIN loyalty_fifo_operation release_operation
         ON release_operation.resource_id = $2
        AND release_operation.operation_kind = 'HOLD_RELEASE'
       WHERE allocation.debit_entry_id = $1`,
      [debit.entry.id, hold.id],
    );
    expect(state.rows).toEqual([
      {
        point_lot_id: second.lotId,
        debit_sequence: expect.any(String),
        release_sequence: expect.any(String),
      },
    ]);
    expect(BigInt(state.rows[0]!.debit_sequence)).toBeLessThan(
      BigInt(state.rows[0]!.release_sequence),
    );
    expect(first.lotId).not.toBe(second.lotId);

    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    await expect(
      reconciler.reconcile(tenantA, accountId, new Date(at.getTime() + 1)),
    ).resolves.toMatchObject({ balance: 5n, available: 5n });
    await expect(
      reconciler.reconcile(tenantA, accountId, new Date(at.getTime() + 2)),
    ).resolves.toMatchObject({ balance: 5n, available: 5n, createdLots: 0, createdAllocations: 0 });
  });

  it('reconciles a same-timestamp hold release before debit from the persisted sequence', async () => {
    const { accountId } = await seedAccount();
    const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const at = new Date(base.getTime() + 10_000);
    const hold = await new PostgresLoyaltyHoldGateway(
      runtimePool,
      () => new Date(at.getTime() - 1),
    ).create({
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:release-before-debit:${accountId}`,
      quantity: 5n,
      expiresAt: new Date(at.getTime() + 60_000),
    });
    await new PostgresLoyaltyHoldGateway(runtimePool, () => at).release(tenantA, hold.id);
    const debit = await post({
      accountId,
      kind: 'DEBIT',
      quantity: -5n,
      sourceKey: `${prefix}:release-before-debit-spend:${accountId}`,
      at,
    });

    const state = await ownerPool.query<{
      point_lot_id: string;
      debit_sequence: string;
      release_sequence: string;
    }>(
      `SELECT allocation.point_lot_id,
         debit_operation.sequence::text AS debit_sequence,
         release_operation.sequence::text AS release_sequence
       FROM ledger_allocation allocation
       JOIN loyalty_fifo_operation debit_operation
         ON debit_operation.resource_id = allocation.debit_entry_id
        AND debit_operation.operation_kind = 'DEBIT'
       JOIN loyalty_fifo_operation release_operation
         ON release_operation.resource_id = $2
        AND release_operation.operation_kind = 'HOLD_RELEASE'
       WHERE allocation.debit_entry_id = $1`,
      [debit.entry.id, hold.id],
    );
    expect(state.rows[0]?.point_lot_id).toBe(first.lotId);
    expect(BigInt(state.rows[0]!.release_sequence)).toBeLessThan(
      BigInt(state.rows[0]!.debit_sequence),
    );

    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    await expect(
      reconciler.reconcile(tenantA, accountId, new Date(at.getTime() + 1)),
    ).resolves.toMatchObject({ balance: 5n, available: 5n });
    await expect(
      reconciler.reconcile(tenantA, accountId, new Date(at.getTime() + 2)),
    ).resolves.toMatchObject({ balance: 5n, available: 5n, createdLots: 0, createdAllocations: 0 });
  });

  it('replays new-hold versus old-hold release by sequence at the same timestamp', async () => {
    const at = new Date(base.getTime() + 11_000);
    for (const newHoldFirst of [true, false]) {
      const { accountId } = await seedAccount();
      const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
      const second = await seedLot({
        accountId,
        quantity: 5n,
        expiresAt: null,
        createdAt: new Date(base.getTime() + 1),
      });
      const oldHold = await new PostgresLoyaltyHoldGateway(
        runtimePool,
        () => new Date(at.getTime() - 1),
      ).create({
        tenantId: tenantA,
        accountId,
        sourceKey: `${prefix}:old-hold:${newHoldFirst}:${accountId}`,
        quantity: 5n,
        expiresAt: new Date(at.getTime() + 60_000),
      });
      const atGateway = new PostgresLoyaltyHoldGateway(runtimePool, () => at);
      const createNewHold = () =>
        atGateway.create({
          tenantId: tenantA,
          accountId,
          sourceKey: `${prefix}:new-hold:${newHoldFirst}:${accountId}`,
          quantity: 5n,
          expiresAt: new Date(at.getTime() + 60_000),
        });
      const newHold = newHoldFirst ? await createNewHold() : undefined;
      await atGateway.release(tenantA, oldHold.id);
      const finalNewHold = newHold ?? (await createNewHold());

      const state = await ownerPool.query<{
        point_lot_id: string;
        hold_sequence: string;
        release_sequence: string;
      }>(
        `SELECT allocation.point_lot_id,
           hold_operation.sequence::text AS hold_sequence,
           release_operation.sequence::text AS release_sequence
         FROM loyalty_hold_allocation allocation
         JOIN loyalty_fifo_operation hold_operation
           ON hold_operation.resource_id = allocation.hold_id
          AND hold_operation.operation_kind = 'HOLD'
         JOIN loyalty_fifo_operation release_operation
           ON release_operation.resource_id = $2
          AND release_operation.operation_kind = 'HOLD_RELEASE'
         WHERE allocation.hold_id = $1`,
        [finalNewHold.id, oldHold.id],
      );
      expect(state.rows[0]?.point_lot_id).toBe(newHoldFirst ? second.lotId : first.lotId);
      expect(BigInt(state.rows[0]!.hold_sequence) < BigInt(state.rows[0]!.release_sequence)).toBe(
        newHoldFirst,
      );
      await expect(
        new PostgresLoyaltyReconciler(ownerPool).reconcile(
          tenantA,
          accountId,
          new Date(at.getTime() + 1),
        ),
      ).resolves.toMatchObject({ balance: 10n, available: 5n });
    }
  });

  it('serializes concurrent same-timestamp release and debit into a reconciliable state', async () => {
    const { accountId } = await seedAccount();
    const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    const second = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const at = new Date(base.getTime() + 12_000);
    const hold = await new PostgresLoyaltyHoldGateway(
      runtimePool,
      () => new Date(at.getTime() - 1),
    ).create({
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:concurrent-release:${accountId}`,
      quantity: 5n,
      expiresAt: new Date(at.getTime() + 60_000),
    });
    const releaseGateway = new PostgresLoyaltyHoldGateway(concurrencyPool, () => at);
    const [release, debit] = await Promise.all([
      releaseGateway.release(tenantA, hold.id),
      post({
        accountId,
        kind: 'DEBIT',
        quantity: -5n,
        sourceKey: `${prefix}:concurrent-release-spend:${accountId}`,
        at,
        selected: concurrentLedger,
      }),
    ]);
    expect(release.status).toBe('RELEASED');
    const state = await ownerPool.query<{
      point_lot_id: string;
      debit_sequence: string;
      release_sequence: string;
    }>(
      `SELECT allocation.point_lot_id,
         debit_operation.sequence::text AS debit_sequence,
         release_operation.sequence::text AS release_sequence
       FROM ledger_allocation allocation
       JOIN loyalty_fifo_operation debit_operation
         ON debit_operation.resource_id = allocation.debit_entry_id
        AND debit_operation.operation_kind = 'DEBIT'
       JOIN loyalty_fifo_operation release_operation
         ON release_operation.resource_id = $2
        AND release_operation.operation_kind = 'HOLD_RELEASE'
       WHERE allocation.debit_entry_id = $1`,
      [debit.entry.id, hold.id],
    );
    const debitWon =
      BigInt(state.rows[0]!.debit_sequence) < BigInt(state.rows[0]!.release_sequence);
    expect(state.rows[0]?.point_lot_id).toBe(debitWon ? second.lotId : first.lotId);
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(at.getTime() + 1),
      ),
    ).resolves.toMatchObject({ balance: 5n, available: 5n });
  });

  it('assigns unique continuous FIFO sequences to concurrent same-timestamp operations', async () => {
    const { accountId } = await seedAccount();
    const lots = [];
    for (let index = 0; index < 12; index += 1) {
      lots.push(
        await seedLot({
          accountId,
          quantity: 1n,
          expiresAt: null,
          createdAt: new Date(base.getTime() + index),
        }),
      );
    }
    const at = new Date(base.getTime() + 8_000);
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        post({
          accountId,
          kind: 'DEBIT',
          quantity: -1n,
          sourceKey: `${prefix}:sequenced-concurrent:${accountId}:${index}`,
          at,
          selected: concurrentLedger,
        }),
      ),
    );
    const operations = await ownerPool.query<{
      sequence: string;
      operation_kind: string;
      point_lot_id: string | null;
    }>(
      `SELECT operation.sequence::text, operation.operation_kind, allocation.point_lot_id
       FROM loyalty_fifo_operation operation
       LEFT JOIN ledger_allocation allocation ON allocation.debit_entry_id = operation.resource_id
       WHERE operation.account_id = $1 ORDER BY operation.sequence`,
      [accountId],
    );
    expect(operations.rows.map(({ sequence }) => Number(sequence))).toEqual(
      Array.from({ length: 24 }, (_, index) => index + 1),
    );
    expect(
      operations.rows
        .filter(({ operation_kind }) => operation_kind === 'DEBIT')
        .map(({ point_lot_id }) => point_lot_id),
    ).toEqual(lots.map(({ lotId }) => lotId));
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(at.getTime() + 1),
      ),
    ).resolves.toMatchObject({ balance: 0n, available: 0n });
  }, 20_000);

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
        `INSERT INTO loyalty_fifo_operation (
           id, tenant_id, account_id, sequence, operation_kind, resource_id,
           occurred_at, recorded_at, created_at
         ) VALUES
           ($1, $5, $6, 1, 'CREDIT', $3, $7, $7, $7),
           ($2, $5, $6, 2, 'DEBIT', $4, $8, $8, $8)`,
        [
          randomUUID(),
          randomUUID(),
          creditId,
          debitId,
          tenantA,
          accountId,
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

  it('rejects a complete allocation assigned to the wrong expires_at FIFO lot', async () => {
    const { accountId, membershipId } = await seedAccount();
    const occurredAt = new Date('2033-01-01T00:00:00Z');
    const first = await seedActivityLot({
      accountId,
      membershipId,
      quantity: 5n,
      expiresAfterDays: 30,
      occurredAt,
      recordedAt: occurredAt,
    });
    const second = await seedActivityLot({
      accountId,
      membershipId,
      quantity: 5n,
      expiresAfterDays: 60,
      occurredAt,
      recordedAt: new Date(occurredAt.getTime() + 1),
    });
    const debitAt = new Date(occurredAt.getTime() + 2);
    const debit = await post({ accountId, kind: 'DEBIT', quantity: -5n, at: debitAt });
    await replaceDebitProjection({
      accountId,
      debitEntryId: debit.entry.id,
      pointLotId: second.lotId,
      quantity: 5n,
      createdAt: debitAt,
    });
    expect(first.expiresAt < second.expiresAt).toBe(true);
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(debitAt.getTime() + 1),
      ),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION' });
  });

  it('rejects an activity lot whose expires_at differs from its historical policy snapshot', async () => {
    const { accountId, membershipId } = await seedAccount();
    const occurredAt = new Date('2033-04-01T00:00:00Z');
    const lot = await seedActivityLot({
      accountId,
      membershipId,
      quantity: 5n,
      expiresAfterDays: 30,
      occurredAt,
      recordedAt: occurredAt,
    });
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(
        "UPDATE point_lot SET expires_at = expires_at + interval '1 day' WHERE id = $1",
        [lot.lotId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(occurredAt.getTime() + 1),
      ),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION' });
  });

  it('rejects a complete allocation that violates the created_at FIFO tie-break', async () => {
    const { accountId } = await seedAccount();
    const commonExpiry = null;
    const older = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: commonExpiry,
      createdAt: base,
    });
    const newer = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: commonExpiry,
      createdAt: new Date(base.getTime() + 1),
    });
    const debitAt = new Date(base.getTime() + 2);
    const debit = await post({ accountId, kind: 'DEBIT', quantity: -5n, at: debitAt });
    await replaceDebitProjection({
      accountId,
      debitEntryId: debit.entry.id,
      pointLotId: newer.lotId,
      quantity: 5n,
      createdAt: debitAt,
    });
    expect(older.lotId).not.toBe(newer.lotId);
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(debitAt.getTime() + 1),
      ),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION' });
  });

  it('rejects a complete allocation that violates the UUID FIFO tie-break', async () => {
    const { accountId } = await seedAccount();
    const [firstId, secondId] = [randomUUID(), randomUUID()].sort() as [string, string];
    await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base, lotId: secondId });
    await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base, lotId: firstId });
    const debitAt = new Date(base.getTime() + 1);
    const debit = await post({ accountId, kind: 'DEBIT', quantity: -5n, at: debitAt });
    await replaceDebitProjection({
      accountId,
      debitEntryId: debit.entry.id,
      pointLotId: secondId,
      quantity: 5n,
      createdAt: debitAt,
    });
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(debitAt.getTime() + 1),
      ),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION' });
  });

  it('rejects a complete hold allocation assigned to a non-FIFO lot', async () => {
    const { accountId } = await seedAccount();
    const first = await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    const second = await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const holdAt = new Date(base.getTime() + 2);
    const gateway = new PostgresLoyaltyHoldGateway(runtimePool, () => holdAt);
    const hold = await gateway.create({
      tenantId: tenantA,
      accountId,
      sourceKey: `${prefix}:wrong-hold-fifo:${accountId}`,
      quantity: 5n,
      expiresAt: new Date(base.getTime() + 10_000),
    });
    await replaceHoldProjection({
      accountId,
      holdId: hold.id,
      pointLotId: second.lotId,
      quantity: 5n,
      createdAt: holdAt,
    });
    expect(first.lotId).not.toBe(second.lotId);
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        accountId,
        new Date(holdAt.getTime() + 1),
      ),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION' });
  });

  it('leaves a correct FIFO projection and the immutable ledger unchanged on repeated reconciliation', async () => {
    const { accountId } = await seedAccount();
    await seedLot({ accountId, quantity: 5n, expiresAt: null, createdAt: base });
    await seedLot({
      accountId,
      quantity: 5n,
      expiresAt: null,
      createdAt: new Date(base.getTime() + 1),
    });
    const debitAt = new Date(base.getTime() + 2);
    await post({ accountId, kind: 'DEBIT', quantity: -6n, at: debitAt });
    const ledgerBefore = await ownerPool.query(
      'SELECT id, quantity, source_key, recorded_at FROM ledger_entry WHERE account_id = $1 ORDER BY id',
      [accountId],
    );
    const allocationsBefore = await ownerPool.query(
      `SELECT debit_entry_id, point_lot_id, quantity, created_at
       FROM ledger_allocation WHERE account_id = $1 ORDER BY debit_entry_id, point_lot_id`,
      [accountId],
    );
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    const expected = {
      balance: 4n,
      available: 4n,
      debt: 0n,
      createdLots: 0,
      createdAllocations: 0,
    };
    expect(await reconciler.reconcile(tenantA, accountId, new Date(debitAt.getTime() + 1))).toEqual(
      expected,
    );
    expect(await reconciler.reconcile(tenantA, accountId, new Date(debitAt.getTime() + 2))).toEqual(
      expected,
    );
    expect(
      (
        await ownerPool.query(
          'SELECT id, quantity, source_key, recorded_at FROM ledger_entry WHERE account_id = $1 ORDER BY id',
          [accountId],
        )
      ).rows,
    ).toEqual(ledgerBefore.rows);
    expect(
      (
        await ownerPool.query(
          `SELECT debit_entry_id, point_lot_id, quantity, created_at
           FROM ledger_allocation WHERE account_id = $1 ORDER BY debit_entry_id, point_lot_id`,
          [accountId],
        )
      ).rows,
    ).toEqual(allocationsBefore.rows);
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
    expect((await runtimePool.query('SELECT id FROM loyalty_fifo_operation')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      expect(
        (await client.query('SELECT id FROM point_lot WHERE account_id = $1', [accountA.accountId]))
          .rows,
      ).toHaveLength(1);
      expect(
        (
          await client.query('SELECT id FROM loyalty_fifo_operation WHERE account_id = $1', [
            accountA.accountId,
          ])
        ).rows,
      ).toHaveLength(1);
      await expect(client.query('DELETE FROM point_lot')).rejects.toMatchObject({ code: '42501' });
    });
    for (const table of [
      'point_lot',
      'ledger_allocation',
      'loyalty_hold',
      'loyalty_hold_allocation',
      'loyalty_fifo_operation',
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
        expect((await client.query('SELECT id FROM loyalty_fifo_operation')).rows).toEqual([]);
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
    await expect(workerPool.query('SELECT id FROM loyalty_fifo_operation')).rejects.toMatchObject({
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
