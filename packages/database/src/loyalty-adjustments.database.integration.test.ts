import { randomUUID } from 'node:crypto';
import {
  assertSpendable,
  createLedgerEntry,
  deriveLoyaltyPosition,
  type LoyaltyAdjustmentResult,
  type RecordActivityCommand,
  type RecordLoyaltyAdjustmentCommand,
} from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import {
  PostgresLoyaltyAdjustmentCommandGateway,
  type LoyaltyAdjustmentFailurePoint,
} from './loyalty-adjustments';
import {
  PostgresLoyaltyLedgerTransaction,
  PostgresLoyaltyProjectionRebuilder,
} from './loyalty-ledger';
import { PostgresLoyaltyHoldGateway, PostgresLoyaltyReconciler } from './loyalty-fifo';
import { withCustomerTenantTransaction, withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid32-db-${randomUUID().slice(0, 8)}`;
const occurredAt = new Date('2026-09-17T10:00:00.000Z');
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('PostgreSQL returns, corrections and loyalty debt', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 1 });
  const concurrencyPool = new Pool({ connectionString: runtimeUrl, max: 12 });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const activities = new PostgresActivityCommandGateway(concurrencyPool);
  const adjustments = new PostgresLoyaltyAdjustmentCommandGateway(concurrencyPool);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeHistorical = randomUUID();
  const storeB = randomUUID();
  const programA = randomUUID();
  const programB = randomUUID();
  const versionA = randomUUID();
  const holdConflictVersionA = randomUUID();
  const versionB = randomUUID();
  const members = {
    main: randomUUID(),
    concurrency: randomUUID(),
    sameSource: randomUUID(),
    conflict: randomUUID(),
    idempotency: randomUUID(),
    debt: randomUUID(),
    activityDebt: randomUUID(),
    historical: randomUUID(),
    rollback1: randomUUID(),
    rollback2: randomUUID(),
    rollback3: randomUUID(),
    holdConflictRelease: randomUUID(),
    holdConflictExpiry: randomUUID(),
    holdReturnRace: randomUUID(),
    tenantB: randomUUID(),
  };
  const actorRef = `staff-membership:${randomUUID()}`;
  const earned = new Map<keyof typeof members, LoyaltyAdjustmentResult & { accountId: string }>();

  function activityCommand(
    membershipId: string,
    storeId: string,
    sourceRef: string,
    tenantId = tenantA,
  ): RecordActivityCommand {
    return {
      tenantId,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef,
      membershipId,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef,
      occurredAt,
      observedMinor: null,
      currency: null,
    };
  }

  function adjustmentCommand(
    activityId: string,
    overrides: Partial<RecordLoyaltyAdjustmentCommand> = {},
  ): RecordLoyaltyAdjustmentCommand {
    return {
      tenantId: tenantA,
      idempotencyKey: randomUUID(),
      requestId: randomUUID(),
      actorRef,
      activityId,
      kind: 'RETURN',
      sourceRef: `${prefix}:adjustment:${randomUUID()}`,
      quantity: 1n,
      reason: 'Qualifying purchase returned.',
      ...overrides,
    };
  }

  async function accountBaseAt(accountId: string): Promise<Date> {
    const result = await ownerPool.query<{ base_at: Date }>(
      `SELECT greatest(clock_timestamp(), account.created_at, account.updated_at)
         + interval '1 second' AS base_at
       FROM loyalty_account account
       WHERE account.id = $1`,
      [accountId],
    );
    return result.rows[0]!.base_at;
  }

  async function publishVersion(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    mode: 'POINTS' | 'VISITS';
    units: number;
  }) {
    const now = new Date('2026-09-17T09:00:00.000Z');
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, $4, 'DRAFT', 'UTC', $5, NULL, $5, $5, NULL, NULL)`,
      [input.versionId, input.tenantId, input.programId, input.mode, now],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [
        randomUUID(),
        input.tenantId,
        input.versionId,
        input.mode === 'POINTS'
          ? { type: 'FIXED_POINTS', units: input.units }
          : { type: 'FIXED_VISIT' },
        now,
      ],
    );
    await withTenantTransaction(runtimePool, input.tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        input.tenantId,
        input.programId,
        input.versionId,
        now,
      ]),
    );
  }

  beforeAll(async () => {
    const now = new Date('2026-09-17T08:00:00.000Z');
    for (const [tenantId, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [tenantId, `FID-32 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, now],
      );
    }
    for (const [id, tenantId, code] of [
      [storeA, tenantA, 'a'],
      [storeHistorical, tenantA, 'historical'],
      [storeB, tenantB, 'b'],
    ]) {
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, google_review_url, hours,
           brand_config, version, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, $4, 'UTC', 'ACTIVE', NULL, $5, NULL, 1, $6, $6, NULL)`,
        [id, tenantId, `${prefix}-${code}`, `${prefix}-${code}`, hours, now],
      );
    }

    for (const [name, membershipId] of Object.entries(members)) {
      const tenantId = name === 'tenantB' ? tenantB : tenantA;
      const customerId = randomUUID();
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at, status,
           created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${prefix}-${customerId}`, `${customerId}@example.test`, now],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [membershipId, tenantId, customerId, now],
      );
    }

    for (const [tenantId, programId, name] of [
      [tenantA, programA, 'points'],
      [tenantB, programB, 'visits'],
    ]) {
      await ownerPool.query(
        `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
        [programId, tenantId, `${prefix}-${name}`, now],
      );
    }
    await publishVersion({
      tenantId: tenantA,
      programId: programA,
      versionId: versionA,
      mode: 'POINTS',
      units: 7,
    });
    await publishVersion({
      tenantId: tenantB,
      programId: programB,
      versionId: versionB,
      mode: 'VISITS',
      units: 1,
    });

    for (const [name, membershipId] of Object.entries(members) as Array<
      [keyof typeof members, string]
    >) {
      if (
        name === 'holdConflictRelease' ||
        name === 'holdConflictExpiry' ||
        name === 'holdReturnRace'
      ) {
        continue;
      }
      const isTenantB = name === 'tenantB';
      const result = await activities.record(
        activityCommand(
          membershipId,
          name === 'historical' ? storeHistorical : isTenantB ? storeB : storeA,
          `${prefix}:activity:${name}`,
          isTenantB ? tenantB : tenantA,
        ),
      );
      earned.set(name, {
        adjustmentId: result.result.activityId,
        activityId: result.result.activityId,
        kind: 'RETURN',
        unit: result.result.unit,
        quantity: result.result.earnedQuantity,
        ledgerEntryId: result.result.ledgerEntryId,
        balance: result.result.balance,
        available: result.result.balance,
        debt: '0',
        accountId: result.result.accountId,
      });
    }

    const holdPolicyAt = new Date(occurredAt.getTime() + 1);
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 2, 'POINTS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
      [holdConflictVersionA, tenantA, programA, holdPolicyAt],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [
        randomUUID(),
        tenantA,
        holdConflictVersionA,
        { type: 'FIXED_POINTS', units: 10 },
        holdPolicyAt,
      ],
    );
    await withTenantTransaction(runtimePool, tenantA, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 1, $4)', [
        tenantA,
        programA,
        holdConflictVersionA,
        holdPolicyAt,
      ]),
    );
    for (const [index, name] of [
      'holdConflictRelease',
      'holdConflictExpiry',
      'holdReturnRace',
    ].entries()) {
      const membershipId = members[name as keyof typeof members];
      const specialOccurredAt = new Date(holdPolicyAt.getTime() + index + 1);
      const result = await activities.record({
        ...activityCommand(membershipId, storeA, `${prefix}:activity:${name}`),
        occurredAt: specialOccurredAt,
      });
      earned.set(name as keyof typeof members, {
        adjustmentId: result.result.activityId,
        activityId: result.result.activityId,
        kind: 'RETURN',
        unit: result.result.unit,
        quantity: result.result.earnedQuantity,
        ledgerEntryId: result.result.ledgerEntryId,
        balance: result.result.balance,
        available: result.result.balance,
        debt: '0',
        accountId: result.result.accountId,
      });
    }

    await ownerPool.query(
      `UPDATE membership SET status = 'SUSPENDED', suspended_at = $1, updated_at = $1
       WHERE id = $2`,
      [new Date('2026-09-17T11:00:00.000Z'), members.historical],
    );
    await ownerPool.query(
      `UPDATE store SET status = 'SUSPENDED', suspended_at = $1, updated_at = $1, version = version + 1
       WHERE id = $2`,
      [new Date('2026-09-17T11:00:00.000Z'), storeHistorical],
    );
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), concurrencyPool.end(), ownerPool.end()]);
  });

  it('posts partial RETURN and CORRECTION debits up to exactly the original gain', async () => {
    const source = earned.get('main')!;
    const first = await adjustments.record(
      adjustmentCommand(source.activityId, { kind: 'CORRECTION', quantity: 2n }),
    );
    expect(first.result).toMatchObject({ kind: 'CORRECTION', quantity: '2', balance: '5' });
    const second = await adjustments.record(adjustmentCommand(source.activityId, { quantity: 5n }));
    expect(second.result).toMatchObject({ kind: 'RETURN', quantity: '5', balance: '0' });
    await expect(
      adjustments.record(adjustmentCommand(source.activityId, { quantity: 1n })),
    ).rejects.toMatchObject({ code: 'RETURN_QUANTITY_EXCEEDS_SOURCE' });

    const rows = await ownerPool.query<{
      reversals: string;
      quantity: string;
      debits: string;
      events: string;
    }>(
      `SELECT count(DISTINCT reversal.id)::text AS reversals,
              sum(reversal.quantity)::text AS quantity,
              count(DISTINCT entry.id)::text AS debits,
              count(DISTINCT event.id)::text AS events
       FROM activity_reversal reversal
       JOIN ledger_entry entry ON entry.id = reversal.ledger_entry_id
       JOIN outbox_event event
         ON event.aggregate_type = 'activity-reversal' AND event.aggregate_id = reversal.id
       WHERE reversal.activity_id = $1`,
      [source.activityId],
    );
    expect(rows.rows).toEqual([{ reversals: '2', quantity: '7', debits: '2', events: '2' }]);
  });

  it('bounds 12 concurrent returns of one unit to 7 successes and 5 refusals', async () => {
    const source = earned.get('concurrency')!;
    const beforeB = await ownerPool.query(
      'SELECT count(*)::text AS count FROM activity_reversal WHERE tenant_id = $1',
      [tenantB],
    );
    const calls = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        adjustments.record(
          adjustmentCommand(source.activityId, {
            sourceRef: `${prefix}:concurrent:${index}`,
            quantity: 1n,
          }),
        ),
      ),
    );
    expect(calls.filter((call) => call.status === 'fulfilled')).toHaveLength(7);
    expect(
      calls.filter(
        (call) =>
          call.status === 'rejected' && call.reason.code === 'RETURN_QUANTITY_EXCEEDS_SOURCE',
      ),
    ).toHaveLength(5);
    const aggregate = await ownerPool.query<{
      reversals: string;
      quantity: string;
      debits: string;
      balance: string;
    }>(
      `SELECT count(DISTINCT reversal.id)::text AS reversals,
              sum(reversal.quantity)::text AS quantity,
              count(DISTINCT entry.id)::text AS debits,
              account.balance::text AS balance
       FROM activity_reversal reversal
       JOIN ledger_entry entry ON entry.id = reversal.ledger_entry_id
       JOIN loyalty_account account ON account.id = reversal.account_id
       WHERE reversal.activity_id = $1
       GROUP BY account.balance`,
      [source.activityId],
    );
    expect(aggregate.rows).toEqual([{ reversals: '7', quantity: '7', debits: '7', balance: '0' }]);
    expect(
      (
        await ownerPool.query(
          'SELECT count(*)::text AS count FROM activity_reversal WHERE tenant_id = $1',
          [tenantB],
        )
      ).rows,
    ).toEqual(beforeB.rows);
  }, 20_000);

  it('serializes 12 identical durable sources into one reversal, debit and event', async () => {
    const source = earned.get('sameSource')!;
    const base = adjustmentCommand(source.activityId, {
      sourceRef: `${prefix}:same-source`,
      quantity: 3n,
    });
    const calls = await Promise.all(
      Array.from({ length: 12 }, () =>
        adjustments.record({ ...base, idempotencyKey: randomUUID(), requestId: randomUUID() }),
      ),
    );
    expect(new Set(calls.map((call) => call.result.adjustmentId)).size).toBe(1);
    expect(new Set(calls.map((call) => call.result.ledgerEntryId)).size).toBe(1);
    const aggregate = await ownerPool.query(
      `SELECT count(DISTINCT reversal.id)::text AS reversals,
              count(DISTINCT entry.id)::text AS debits,
              count(DISTINCT event.id)::text AS events
       FROM activity_reversal reversal
       JOIN ledger_entry entry ON entry.id = reversal.ledger_entry_id
       JOIN outbox_event event ON event.aggregate_id = reversal.id
       WHERE reversal.tenant_id = $1 AND reversal.source_ref = $2`,
      [tenantA, base.sourceRef],
    );
    expect(aggregate.rows).toEqual([{ reversals: '1', debits: '1', events: '1' }]);
  }, 20_000);

  it('allows one source-content winner and returns stable conflicts to the others', async () => {
    const source = earned.get('conflict')!;
    const sourceRef = `${prefix}:source-conflict`;
    const calls = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        adjustments.record(
          adjustmentCommand(source.activityId, {
            sourceRef,
            quantity: 1n,
            reason: `Return reason ${index}`,
          }),
        ),
      ),
    );
    expect(calls.filter((call) => call.status === 'fulfilled')).toHaveLength(1);
    expect(
      calls.filter(
        (call) => call.status === 'rejected' && call.reason.code === 'ADJUSTMENT_SOURCE_CONFLICT',
      ),
    ).toHaveLength(11);
  }, 20_000);

  it('replays one Idempotency-Key and rejects the same key with another body', async () => {
    const source = earned.get('idempotency')!;
    const command = adjustmentCommand(source.activityId, {
      idempotencyKey: `${prefix}:idempotency`,
      sourceRef: `${prefix}:idempotency-source`,
      quantity: 2n,
    });
    const calls = await Promise.all(
      Array.from({ length: 12 }, () => adjustments.record({ ...command })),
    );
    for (const call of calls) expect(call.result).toEqual(calls[0]!.result);
    await expect(
      adjustments.record({ ...command, reason: 'Different validated body.' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  }, 20_000);

  it('creates explained debt after historical consumption and blocks spendability', async () => {
    const source = earned.get('debt')!;
    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const ledger = new PostgresLoyaltyLedgerTransaction(client);
      await ledger.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId: tenantA,
          accountId: source.accountId,
          entryKind: 'DEBIT',
          quantity: -5n,
          sourceKey: `${prefix}:historical-consumption`,
          occurredAt: new Date(),
          recordedAt: new Date(),
        }),
      );
    });
    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        const ledger = new PostgresLoyaltyLedgerTransaction(client);
        const attemptedAt = new Date();
        await ledger.postEntry(
          createLedgerEntry({
            id: randomUUID(),
            tenantId: tenantA,
            accountId: source.accountId,
            entryKind: 'DEBIT',
            quantity: -3n,
            sourceKey: `${prefix}:ordinary-debit-creating-debt`,
            occurredAt: attemptedAt,
            recordedAt: attemptedAt,
          }),
        );
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_INSUFFICIENT_AVAILABLE' });
    const result = await adjustments.record(
      adjustmentCommand(source.activityId, { quantity: 7n, sourceRef: `${prefix}:debt-return` }),
    );
    expect(result.result).toMatchObject({ balance: '-5', available: '0', debt: '5' });
    expect(() => assertSpendable(-5n, 1n)).toThrowError(
      expect.objectContaining({ code: 'LOYALTY_DEBT_OUTSTANDING' }),
    );
    const history = await ownerPool.query<{ entry_kind: string; quantity: string }>(
      `SELECT entry_kind, quantity::text AS quantity FROM ledger_entry
       WHERE account_id = $1 ORDER BY recorded_at, id`,
      [source.accountId],
    );
    expect(history.rows.map((row) => row.quantity).sort()).toEqual(['-5', '-7', '7']);

    await ownerPool.query('UPDATE loyalty_account SET balance = 999 WHERE id = $1', [
      source.accountId,
    ]);
    const rebuilt = await new PostgresLoyaltyProjectionRebuilder(ownerPool).rebuild(
      tenantA,
      source.accountId,
      new Date(),
    );
    expect(rebuilt.balance).toBe(-5n);

    const partialCredit = await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const creditedAt = new Date();
      return new PostgresLoyaltyLedgerTransaction(client).postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId: tenantA,
          accountId: source.accountId,
          entryKind: 'CREDIT',
          quantity: 2n,
          sourceKey: `${prefix}:debt-credit-partial`,
          occurredAt: creditedAt,
          recordedAt: creditedAt,
        }),
      );
    });
    expect(partialCredit.balance).toBe(-3n);
    expect(deriveLoyaltyPosition(partialCredit.balance)).toEqual({
      balance: -3n,
      available: 0n,
      debt: 3n,
    });
    expect(() => assertSpendable(partialCredit.balance, 1n)).toThrowError(
      expect.objectContaining({ code: 'LOYALTY_DEBT_OUTSTANDING' }),
    );

    const clearingCredit = await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const creditedAt = new Date();
      return new PostgresLoyaltyLedgerTransaction(client).postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId: tenantA,
          accountId: source.accountId,
          entryKind: 'CREDIT',
          quantity: 3n,
          sourceKey: `${prefix}:debt-credit-clearing`,
          occurredAt: creditedAt,
          recordedAt: creditedAt,
        }),
      );
    });
    expect(clearingCredit.balance).toBe(0n);
    expect(deriveLoyaltyPosition(clearingCredit.balance)).toEqual({
      balance: 0n,
      available: 0n,
      debt: 0n,
    });
  });

  it('lets a FID-29 Activity CREDIT reduce debt while Activity, ledger and outbox commit', async () => {
    const initial = earned.get('activityDebt')!;
    const buffer = await activities.record(
      activityCommand(members.activityDebt, storeA, `${prefix}:activity-debt-buffer`),
    );
    expect(buffer.result.balance).toBe('14');

    await withTenantTransaction(runtimePool, tenantA, async (client) => {
      const consumedAt = new Date();
      const posting = await new PostgresLoyaltyLedgerTransaction(client).postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId: tenantA,
          accountId: initial.accountId,
          entryKind: 'DEBIT',
          quantity: -12n,
          sourceKey: `${prefix}:activity-debt-consumption`,
          occurredAt: consumedAt,
          recordedAt: consumedAt,
        }),
      );
      expect(posting.balance).toBe(2n);
    });
    await expect(
      adjustments.record(
        adjustmentCommand(initial.activityId, {
          quantity: 7n,
          sourceRef: `${prefix}:activity-debt-return-initial`,
        }),
      ),
    ).resolves.toMatchObject({ result: { balance: '-5' } });
    await expect(
      adjustments.record(
        adjustmentCommand(buffer.result.activityId, {
          quantity: 7n,
          sourceRef: `${prefix}:activity-debt-return-buffer`,
        }),
      ),
    ).resolves.toMatchObject({ result: { balance: '-12' } });

    const recovery = await activities.record(
      activityCommand(members.activityDebt, storeA, `${prefix}:activity-debt-recovery`),
    );
    expect(recovery.result).toMatchObject({
      status: 'ACCEPTED',
      earnedQuantity: '7',
      balance: '-5',
    });
    expect(deriveLoyaltyPosition(BigInt(recovery.result.balance))).toEqual({
      balance: -5n,
      available: 0n,
      debt: 5n,
    });

    const committed = await ownerPool.query<{
      activities: string;
      credits: string;
      events: string;
      balance: string;
    }>(
      `SELECT count(DISTINCT activity.id)::text AS activities,
              count(DISTINCT entry.id)::text AS credits,
              count(DISTINCT event.id)::text AS events,
              max(account.balance)::text AS balance
       FROM activity
       JOIN loyalty_account account
         ON account.tenant_id = activity.tenant_id
        AND account.membership_id = activity.membership_id
       JOIN ledger_entry entry
         ON entry.tenant_id = activity.tenant_id
        AND entry.account_id = account.id
        AND entry.entry_kind = 'CREDIT'
        AND entry.source_key = 'activity:' || activity.id::text
       JOIN outbox_event event
         ON event.tenant_id = activity.tenant_id
        AND event.aggregate_type = 'activity'
        AND event.aggregate_id = activity.id
        AND event.event_type = 'activity.accepted'
       WHERE activity.tenant_id = $1 AND activity.id = $2
       GROUP BY account.balance`,
      [tenantA, recovery.result.activityId],
    );
    expect(committed.rows).toEqual([{ activities: '1', credits: '1', events: '1', balance: '-5' }]);
  });

  it('allows a historical correction after source Membership and store suspension', async () => {
    const source = earned.get('historical')!;
    await expect(
      adjustments.record(
        adjustmentCommand(source.activityId, {
          kind: 'CORRECTION',
          quantity: 7n,
          sourceRef: `${prefix}:historical-suspended`,
        }),
      ),
    ).resolves.toMatchObject({ result: { balance: '0', available: '0', debt: '0' } });
  });

  it('rolls back an adjustment behind an active hold and succeeds unchanged after release', async () => {
    const source = earned.get('holdConflictRelease')!;
    const holdAt = await accountBaseAt(source.accountId);
    const releaseAt = new Date(holdAt.getTime() + 30 * 60_000);
    const returnAt = new Date(holdAt.getTime() + 60 * 60_000);
    const expiresAt = new Date(holdAt.getTime() + 24 * 60 * 60_000);
    const holdGateway = new PostgresLoyaltyHoldGateway(runtimePool, () => holdAt);
    const hold = await holdGateway.create({
      tenantId: tenantA,
      accountId: source.accountId,
      sourceKey: `${prefix}:adjustment-hold-release`,
      quantity: 4n,
      expiresAt,
    });
    const command = adjustmentCommand(source.activityId, {
      idempotencyKey: `${prefix}:active-hold-conflict`,
      sourceRef: `${prefix}:active-hold-return`,
      quantity: 10n,
    });
    const deterministicAdjustments = new PostgresLoyaltyAdjustmentCommandGateway(
      concurrencyPool,
      () => returnAt,
    );

    await expect(deterministicAdjustments.record(command)).rejects.toMatchObject({
      code: 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT',
    });
    const rolledBack = await ownerPool.query<{
      reversals: string;
      debits: string;
      events: string;
      idempotency: string;
      balance: string;
      hold_status: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM activity_reversal WHERE source_ref = $1) AS reversals,
         (SELECT count(*)::text FROM ledger_entry entry
          WHERE entry.account_id = $2 AND entry.source_key LIKE 'adjustment:%') AS debits,
         (SELECT count(*)::text FROM outbox_event event
          WHERE event.event_type = 'loyalty.adjusted'
            AND event.payload ->> 'activityId' = $3) AS events,
         (SELECT count(*)::text FROM idempotency_record record
          WHERE record.command_name = 'loyalty.adjust.v1'
            AND record.idempotency_key = $4) AS idempotency,
         (SELECT balance::text FROM loyalty_account WHERE id = $2) AS balance,
         (SELECT status FROM loyalty_hold WHERE id = $5) AS hold_status`,
      [
        command.sourceRef,
        source.accountId,
        source.activityId,
        `${actorRef}:${command.idempotencyKey}`,
        hold.id,
      ],
    );
    expect(rolledBack.rows[0]).toEqual({
      reversals: '0',
      debits: '0',
      events: '0',
      idempotency: '0',
      balance: '10',
      hold_status: 'ACTIVE',
    });
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(tenantA, source.accountId, returnAt),
    ).resolves.toMatchObject({ balance: 10n, available: 6n });

    await new PostgresLoyaltyHoldGateway(runtimePool, () => releaseAt).release(tenantA, hold.id);
    const retried = await deterministicAdjustments.record(command);
    expect(retried.result).toMatchObject({ balance: '0', available: '0', debt: '0' });
    const allocation = await ownerPool.query<{ allocated: string; remaining: string }>(
      `SELECT
         (SELECT sum(allocation.quantity)::text FROM ledger_allocation allocation
          JOIN activity_reversal reversal ON reversal.ledger_entry_id = allocation.debit_entry_id
          WHERE reversal.source_ref = $1) AS allocated,
         (SELECT sum(lot.granted_quantity - COALESCE((
           SELECT sum(allocation.quantity) FROM ledger_allocation allocation
           WHERE allocation.point_lot_id = lot.id
         ), 0))::text FROM point_lot lot WHERE lot.account_id = $2) AS remaining`,
      [command.sourceRef, source.accountId],
    );
    expect(allocation.rows[0]).toEqual({ allocated: '10', remaining: '0' });
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    await expect(reconciler.reconcile(tenantA, source.accountId, returnAt)).resolves.toMatchObject({
      balance: 0n,
      available: 0n,
    });
    await expect(
      reconciler.reconcile(tenantA, source.accountId, new Date(returnAt.getTime() + 1)),
    ).resolves.toMatchObject({ balance: 0n, available: 0n });
  });

  it('allows the same adjustment after the protecting hold expires automatically', async () => {
    const source = earned.get('holdConflictExpiry')!;
    const holdAt = await accountBaseAt(source.accountId);
    const expiresAt = new Date(holdAt.getTime() + 60 * 60_000);
    const hold = await new PostgresLoyaltyHoldGateway(runtimePool, () => holdAt).create({
      tenantId: tenantA,
      accountId: source.accountId,
      sourceKey: `${prefix}:adjustment-hold-expiry`,
      quantity: 4n,
      expiresAt,
    });
    const command = adjustmentCommand(source.activityId, {
      idempotencyKey: `${prefix}:expired-hold-retry`,
      sourceRef: `${prefix}:expired-hold-return`,
      quantity: 10n,
    });
    const result = await new PostgresLoyaltyAdjustmentCommandGateway(
      concurrencyPool,
      () => expiresAt,
    ).record(command);
    expect(result.result).toMatchObject({ balance: '0', available: '0', debt: '0' });
    const state = await ownerPool.query<{ status: string; allocated: string }>(
      `SELECT hold.status,
         (SELECT sum(allocation.quantity)::text FROM ledger_allocation allocation
          JOIN activity_reversal reversal ON reversal.ledger_entry_id = allocation.debit_entry_id
          WHERE reversal.source_ref = $2) AS allocated
       FROM loyalty_hold hold WHERE hold.id = $1`,
      [hold.id, command.sourceRef],
    );
    expect(state.rows[0]).toEqual({ status: 'EXPIRED', allocated: '10' });
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(tenantA, source.accountId, expiresAt),
    ).resolves.toMatchObject({ balance: 0n, available: 0n });
  });

  it('serializes concurrent hold creation against RETURN without phantom units', async () => {
    const source = earned.get('holdReturnRace')!;
    const at = await accountBaseAt(source.accountId);
    const holdGateway = new PostgresLoyaltyHoldGateway(concurrencyPool, () => at);
    const raceAdjustments = new PostgresLoyaltyAdjustmentCommandGateway(concurrencyPool, () => at);
    const [holdResult, returnResult] = await Promise.allSettled([
      holdGateway.create({
        tenantId: tenantA,
        accountId: source.accountId,
        sourceKey: `${prefix}:hold-return-race`,
        quantity: 4n,
        expiresAt: new Date(at.getTime() + 60_000),
      }),
      raceAdjustments.record(
        adjustmentCommand(source.activityId, {
          idempotencyKey: `${prefix}:hold-return-race`,
          sourceRef: `${prefix}:hold-return-race`,
          quantity: 10n,
        }),
      ),
    ]);
    expect([holdResult, returnResult].filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1,
    );
    if (holdResult.status === 'fulfilled') {
      expect(returnResult).toMatchObject({
        status: 'rejected',
        reason: { code: 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT' },
      });
    } else {
      expect(holdResult.reason).toMatchObject({ code: 'LOYALTY_FIFO_INSUFFICIENT_AVAILABLE' });
      expect(returnResult.status).toBe('fulfilled');
    }
    const state = await ownerPool.query<{
      balance: string;
      active_holds: string;
      adjustment_allocated: string;
    }>(
      `SELECT account.balance::text AS balance,
         (SELECT COALESCE(sum(hold.quantity), 0)::text FROM loyalty_hold hold
          WHERE hold.account_id = account.id AND hold.status = 'ACTIVE' AND $2 < hold.expires_at)
           AS active_holds,
         (SELECT COALESCE(sum(allocation.quantity), 0)::text FROM ledger_allocation allocation
          JOIN ledger_entry entry ON entry.id = allocation.debit_entry_id
          WHERE entry.account_id = account.id AND entry.source_key LIKE 'adjustment:%')
           AS adjustment_allocated
       FROM loyalty_account account WHERE account.id = $1`,
      [source.accountId, at],
    );
    expect(state.rows[0]).toEqual(
      holdResult.status === 'fulfilled'
        ? { balance: '10', active_holds: '4', adjustment_allocated: '0' }
        : { balance: '0', active_holds: '0', adjustment_allocated: '10' },
    );
    await expect(
      new PostgresLoyaltyReconciler(ownerPool).reconcile(
        tenantA,
        source.accountId,
        new Date(at.getTime() + 1),
      ),
    ).resolves.toMatchObject({ balance: BigInt(state.rows[0]!.balance) });
  }, 20_000);

  it('rolls back reversal, ledger and outbox together at every injected failure point', async () => {
    const points: LoyaltyAdjustmentFailurePoint[] = [
      'after-reversal',
      'after-ledger',
      'after-outbox',
    ];
    for (const [index, point] of points.entries()) {
      const source = earned.get(`rollback${index + 1}` as keyof typeof members)!;
      const sourceRef = `${prefix}:rollback:${point}`;
      const failing = new PostgresLoyaltyAdjustmentCommandGateway(
        concurrencyPool,
        () => new Date(),
        randomUUID,
        async (reached) => {
          if (reached === point) throw new Error(`forced ${point}`);
        },
      );
      await expect(
        failing.record(
          adjustmentCommand(source.activityId, { sourceRef, idempotencyKey: sourceRef }),
        ),
      ).rejects.toThrow(`forced ${point}`);
      const artifacts = await ownerPool.query(
        `SELECT
           (SELECT count(*) FROM activity_reversal WHERE source_ref = $1)::text AS reversals,
           (SELECT count(*) FROM ledger_entry WHERE source_key LIKE 'adjustment:%'
              AND account_id = $2)::text AS debits,
           (SELECT count(*) FROM outbox_event WHERE aggregate_type = 'activity-reversal'
              AND payload ->> 'activityId' = $3)::text AS events,
           (SELECT count(*) FROM idempotency_record
              WHERE command_name = 'loyalty.adjust.v1' AND idempotency_key LIKE '%' || $1)::text
              AS idempotency`,
        [sourceRef, source.accountId, source.activityId],
      );
      expect(artifacts.rows).toEqual([
        { reversals: '0', debits: '0', events: '0', idempotency: '0' },
      ]);
    }
  });

  it('enforces RLS, append-only history, raw-write denial and pool cleanup', async () => {
    const source = earned.get('main')!;
    expect((await runtimePool.query('SELECT id FROM activity_reversal')).rows).toEqual([]);
    await withTenantTransaction(runtimePool, tenantB, async (client) => {
      expect((await client.query('SELECT id FROM activity_reversal')).rows).toEqual([]);
    });
    const customer = await ownerPool.query<{ customer_id: string }>(
      'SELECT customer_id FROM membership WHERE id = $1',
      [members.main],
    );
    await withCustomerTenantTransaction(
      runtimePool,
      customer.rows[0]!.customer_id,
      tenantA,
      async (client) =>
        expect((await client.query('SELECT id FROM activity_reversal')).rows).toEqual([]),
    );
    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        expect((await client.query('SELECT id FROM activity_reversal')).rowCount).toBeGreaterThan(
          0,
        );
        throw new Error('rollback context');
      }),
    ).rejects.toThrow('rollback context');
    expect((await runtimePool.query('SELECT id FROM activity_reversal')).rows).toEqual([]);

    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query(
          `INSERT INTO activity_reversal (
             id, tenant_id, activity_id, account_id, ledger_entry_id, kind, source_ref,
             quantity, reason, actor_ref, occurred_at, recorded_at
           ) VALUES ($1, $2, $3, $4, $5, 'RETURN', $6, 1, 'raw', $7, now(), now())`,
          [
            randomUUID(),
            tenantA,
            source.activityId,
            source.accountId,
            randomUUID(),
            `${prefix}:raw`,
            actorRef,
          ],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const reversalId = (
      await ownerPool.query<{ id: string }>(
        'SELECT id FROM activity_reversal WHERE activity_id = $1 LIMIT 1',
        [source.activityId],
      )
    ).rows[0]!.id;
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('UPDATE activity_reversal SET reason = $1 WHERE id = $2', [
          'changed',
          reversalId,
        ]),
      ),
    ).rejects.toBeTruthy();
    await expect(
      withTenantTransaction(runtimePool, tenantA, (client) =>
        client.query('DELETE FROM activity_reversal WHERE id = $1', [reversalId]),
      ),
    ).rejects.toBeTruthy();
    await expect(runtimePool.query('TRUNCATE activity_reversal')).rejects.toMatchObject({
      code: '42501',
    });

    const relation = await ownerPool.query(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'activity_reversal'`,
    );
    expect(relation.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const privileges = await ownerPool.query(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'fideleo_app' AND table_name = 'activity_reversal'
       ORDER BY privilege_type`,
    );
    expect(privileges.rows).toEqual([{ privilege_type: 'SELECT' }]);
  });

  it('rejects orphan reversal/debit commits and non-adjustment debt at SQL level', async () => {
    const source = earned.get('rollback1')!;
    const owner = await ownerPool.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(
        `INSERT INTO activity_reversal (
           id, tenant_id, activity_id, account_id, ledger_entry_id, kind, source_ref,
           quantity, reason, actor_ref, occurred_at, recorded_at
         ) VALUES ($1, $2, $3, $4, $5, 'RETURN', $6, 1, 'orphan reversal', $7, $8, $8)`,
        [
          randomUUID(),
          tenantA,
          source.activityId,
          source.accountId,
          randomUUID(),
          `${prefix}:orphan-reversal`,
          actorRef,
          new Date('2026-09-17T13:00:00.000Z'),
        ],
      );
      await expect(owner.query('COMMIT')).rejects.toMatchObject({ code: '23503' });
      await owner.query('ROLLBACK');

      await owner.query('BEGIN');
      const fakeAdjustmentId = randomUUID();
      await owner.query(
        `INSERT INTO ledger_entry (
           id, tenant_id, account_id, entry_kind, quantity, source_key, occurred_at, recorded_at
         ) VALUES ($1, $2, $3, 'DEBIT', -1, $4, $5, $5)`,
        [
          randomUUID(),
          tenantA,
          source.accountId,
          `adjustment:${fakeAdjustmentId}`,
          new Date('2026-09-17T13:00:00.000Z'),
        ],
      );
      await expect(owner.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
      await owner.query('ROLLBACK');
    } finally {
      owner.release();
    }

    await expect(
      withTenantTransaction(runtimePool, tenantA, async (client) => {
        const ledger = new PostgresLoyaltyLedgerTransaction(client);
        await ledger.postEntry(
          createLedgerEntry({
            id: randomUUID(),
            tenantId: tenantA,
            accountId: source.accountId,
            entryKind: 'DEBIT',
            quantity: -8n,
            sourceKey: `${prefix}:unvalidated-debt`,
            occurredAt: new Date(),
            recordedAt: new Date(),
          }),
        );
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_INSUFFICIENT_AVAILABLE' });
  });
});
