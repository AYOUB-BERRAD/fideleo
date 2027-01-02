import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { RecordActivityCommand, RecordLoyaltyAdjustmentCommand } from '@fideleo/domain';
import { createLedgerEntry } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import {
  PostgresLoyaltyExpirationProcessor,
  PostgresLoyaltyHoldGateway,
  PostgresLoyaltyReconciler,
} from './loyalty-fifo';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import { runMigrations } from './migrations';
import { withTenantTransaction } from './tenant-context';

const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const databaseName = `fideleo_fid33_backfill_${randomUUID().replaceAll('-', '')}`;
const prefix = `fid33-backfill-${randomUUID().slice(0, 8)}`;
const now = new Date('2026-09-18T10:00:00.000Z');

function inDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

async function databaseSessionPids(adminPool: Pool, database: string): Promise<number[]> {
  const sessions = await adminPool.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity
     WHERE datname = $1 AND pid <> pg_backend_pid()
     ORDER BY pid`,
    [database],
  );
  return sessions.rows.map(({ pid }) => pid);
}

async function waitForDatabaseSessionsToClose(
  adminPool: Pool,
  database: string,
): Promise<number[]> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const pids = await databaseSessionPids(adminPool, database);
    if (pids.length === 0) return pids;
    await delay(25);
  }
  return databaseSessionPids(adminPool, database);
}

describe('FID-33 migration backfill from FID-32 data', () => {
  const adminPool = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let ownerPool: Pool;
  let runtimePool: Pool;
  let workerPool: Pool;
  let preFid33Directory: string;
  const migrationsDirectory = path.resolve('packages/database/migrations');

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    ownerPool = new Pool({ connectionString: inDatabase(ownerUrl, databaseName) });
    runtimePool = new Pool({ connectionString: inDatabase(runtimeUrl, databaseName), max: 4 });
    workerPool = new Pool({ connectionString: inDatabase(workerUrl, databaseName), max: 4 });
    preFid33Directory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid33-pre-'));
    const filenames = (await readdir(migrationsDirectory)).filter(
      (filename) => filename.endsWith('.sql') && filename < '0016_',
    );
    await Promise.all(
      filenames.map((filename) =>
        copyFile(path.join(migrationsDirectory, filename), path.join(preFid33Directory, filename)),
      ),
    );
    const migrated = await runMigrations(ownerPool, preFid33Directory);
    expect(migrated.applied.at(-1)).toBe('0015_fid_32_returns_corrections_debt.sql');
  }, 30_000);

  afterAll(async () => {
    const pools = [ownerPool, runtimePool, workerPool].filter(Boolean) as Pool[];
    const teardownErrors: unknown[] = [];
    let forcedTerminationStarted = false;
    const recordUnexpectedPoolError = (error: Error & { code?: string }) => {
      if (forcedTerminationStarted && error.code === '57P01') return;
      if (!teardownErrors.includes(error)) teardownErrors.push(error);
    };
    for (const pool of pools) pool.on('error', recordUnexpectedPoolError);

    const closedPools = await Promise.allSettled(pools.map((pool) => pool.end()));
    for (const result of closedPools) {
      if (result.status === 'rejected' && !teardownErrors.includes(result.reason)) {
        teardownErrors.push(result.reason);
      }
    }

    let remainingPids: number[] | undefined;
    try {
      remainingPids = await waitForDatabaseSessionsToClose(adminPool, databaseName);
    } catch (error) {
      teardownErrors.push(error);
    }

    if (remainingPids && remainingPids.length > 0) {
      forcedTerminationStarted = true;
      try {
        await adminPool.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [databaseName],
        );
        remainingPids = await waitForDatabaseSessionsToClose(adminPool, databaseName);
      } catch (error) {
        teardownErrors.push(error);
      }
    }

    if (remainingPids && remainingPids.length > 0) {
      teardownErrors.push(
        new Error(
          `Database ${databaseName} still has active sessions after teardown: ${remainingPids.join(', ')}.`,
        ),
      );
    }

    try {
      await adminPool.query(`DROP DATABASE IF EXISTS ${databaseName}`);
      const databaseStillExists = await adminPool.query<{ exists: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
        [databaseName],
      );
      if (databaseStillExists.rows[0]?.exists) {
        teardownErrors.push(new Error(`Database ${databaseName} was not removed during teardown.`));
      }
    } catch (error) {
      teardownErrors.push(error);
    }

    try {
      await adminPool.end();
    } catch (error) {
      teardownErrors.push(error);
    }

    if (teardownErrors.length > 0) {
      throw new AggregateError(teardownErrors, 'FID-33 migration test teardown failed.');
    }
  });

  it('atomically backfills positive, zero and debt accounts, then is migration/rebuild idempotent', async () => {
    const tenantId = randomUUID();
    const storeId = randomUUID();
    const programId = randomUUID();
    const versionId = randomUUID();
    const memberships = {
      positive: randomUUID(),
      zero: randomUUID(),
      debt: randomUUID(),
    };
    await ownerPool.query(
      `INSERT INTO tenant (
         id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       ) VALUES ($1, 'FID-33 backfill', $2, 'ACTIVE', 'fr-FR', $3, $4, $4, NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, now],
    );
    await ownerPool.query(
      `INSERT INTO store (
         id, tenant_id, name, code, timezone, status, google_review_url, hours,
         brand_config, version, created_at, updated_at, suspended_at
       ) VALUES ($1, $2, 'Backfill store', $3, 'UTC', 'ACTIVE', NULL, $4,
         NULL, 1, $5, $5, NULL)`,
      [
        storeId,
        tenantId,
        prefix,
        Object.fromEntries(
          ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(
            (day) => [day, []],
          ),
        ),
        now,
      ],
    );
    for (const [name, membershipId] of Object.entries(memberships)) {
      const customerId = randomUUID();
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at, status,
           created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [customerId, `${prefix}-${name}`, `${prefix}-${name}@example.test`, now],
      );
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
        [membershipId, tenantId, customerId, now],
      );
    }
    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, 'Backfill program', 'ACTIVE', $3, $3)`,
      [programId, tenantId, now],
    );
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 1, 'POINTS', 'DRAFT', 'UTC', $4, NULL, $4, $4, NULL, NULL)`,
      [versionId, tenantId, programId, now],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [randomUUID(), tenantId, versionId, { type: 'FIXED_POINTS', units: 10 }, now],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 0, $4)', [
        tenantId,
        programId,
        versionId,
        now,
      ]),
    );

    const activities = new PostgresActivityCommandGateway(
      runtimePool,
      () => new Date(now.getTime() + 10_000),
    );
    const ledger = new PostgresLoyaltyLedgerRepository(runtimePool);
    const adjustments = new PostgresLoyaltyAdjustmentCommandGateway(
      runtimePool,
      () => new Date(now.getTime() + 30_000),
    );
    const earned = new Map<string, Awaited<ReturnType<typeof activities.record>>['result']>();
    for (const [name, membershipId] of Object.entries(memberships)) {
      const command: RecordActivityCommand = {
        tenantId,
        idempotencyKey: `${prefix}:activity:${name}`,
        requestId: randomUUID(),
        actorRef: `staff-membership:${randomUUID()}`,
        membershipId,
        storeId,
        kind: 'VISIT',
        source: 'STAFF',
        sourceRef: `${prefix}:source:${name}`,
        occurredAt: new Date(now.getTime() + 1_000),
        observedMinor: null,
        currency: null,
      };
      earned.set(name, (await activities.record(command)).result);
    }

    for (const [name, quantity] of [
      ['zero', -10n],
      ['debt', -6n],
    ] as const) {
      const source = earned.get(name)!;
      const at = new Date(now.getTime() + 20_000);
      await ledger.transaction(tenantId, (transaction) =>
        transaction.postEntry(
          createLedgerEntry({
            id: randomUUID(),
            tenantId,
            accountId: source.accountId,
            entryKind: 'DEBIT',
            quantity,
            sourceKey: `${prefix}:spend:${name}`,
            occurredAt: at,
            recordedAt: at,
          }),
        ),
      );
    }
    const debtSource = earned.get('debt')!;
    const adjustment: RecordLoyaltyAdjustmentCommand = {
      tenantId,
      idempotencyKey: `${prefix}:adjustment`,
      requestId: randomUUID(),
      actorRef: `staff-membership:${randomUUID()}`,
      activityId: debtSource.activityId,
      kind: 'RETURN',
      sourceRef: `${prefix}:return`,
      quantity: 8n,
      reason: 'Partial historical return for migration coverage.',
    };
    await expect(adjustments.record(adjustment)).resolves.toMatchObject({
      result: { balance: '-4', available: '0', debt: '4' },
    });

    const ledgerBefore = await ownerPool.query<{ id: string; quantity: string }>(
      `SELECT id, quantity::text AS quantity FROM ledger_entry ORDER BY id`,
    );
    const migrated = await runMigrations(ownerPool, migrationsDirectory);
    expect(migrated).toEqual({
      applied: [
        '0016_fid_33_fifo_expiration_reconciliation.sql',
        '0017_fid_34_reward_catalog_stock.sql',
        '0018_fid_35_reward_grants.sql',
        '0019_fid_36_atomic_redemptions.sql',
        '0020_fid_36_review_fixes.sql',
        '0021_fid_37_store_fulfillment.sql',
        '0022_fid_37_single_use_reward_grants.sql',
        '0023_fid_38_customer_merchant_directory.sql',
        '0024_fid_39_customer_loyalty_history.sql',
        '0025_fid_40_business_operation_context.sql',
        '0026_fid_56_pos_webhook_inbox.sql',
        '0027_fid_56_pos_rate_bucket_cleanup.sql',
        '0028_fid_57_pos_mapping_reconciliation.sql',
        '0029_fid_74_merchant_onboarding.sql',
        '0030_fid_42_loyalty_tiers.sql',
        '0031_fid_42_review_fixes.sql',
        '0032_fid_42_second_review_fixes.sql',
        '0033_fid_43_dated_challenges.sql',
        '0034_fid_43_reward_revocation_projection.sql',
        '0035_fid_44_local_calendar_streaks.sql',
        '0036_fid_46_customer_360.sql',
        '0037_fid_46_timeline_transaction_visibility.sql',
        '0038_fid_46_opaque_timeline_ids.sql',
        '0039_fid_46_tier_history_freshness.sql',
        '0040_fid_42_tier_worker_lock_order.sql',
        '0041_fid_47_segments.sql',
        '0042_fid_47_segment_definition_guards.sql',
        '0043_fid_48_crm_governance.sql',
        '0044_fid_73_public_directory.sql',
        '0045_fid_49_internal_campaigns.sql',
        '0046_fid_65_worker_observability.sql',
        '0047_fid_50_communications_delivery.sql',
        '0048_fid_50_delivery_claim_conflict.sql',
        '0049_fid_50_resend_offline_adapter.sql',
        '0050_fid_78_wallet_cards.sql',
        '0051_fid_78_wallet_card_sync.sql',
        '0052_fid_80_store_terminals.sql',
        '0053_fid_81_merchant_signup.sql',
        '0054_fid_83_platform_subscriptions.sql',
        '0055_fid_84_wallet_store_locations.sql',
        '0056_fid_85_counter_withdrawal_code.sql',
        '0057_fid_86_google_review_link.sql',
        '0058_fid_87_business_results.sql',
        '0059_fid_88_wallet_reminders.sql',
        '0060_fid_88_wallet_birthdays.sql',
        '0061_fid_89_wallet_merchant_messages.sql',
        '0062_fid_99_production_readiness.sql',
        '0063_fid_103_loyalty_account_deadlock.sql',
        '0064_fid_107_customer_contact_import.sql',
        '0065_fid_112_published_prices.sql',
        '0066_fid_114_wallet_card_design.sql',
      ],
      pending: [],
    });
    expect(await runMigrations(ownerPool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
    expect(await runMigrations(ownerPool, migrationsDirectory, false)).toEqual({
      applied: [],
      pending: [],
    });
    const ledgerAfter = await ownerPool.query<{ id: string; quantity: string }>(
      `SELECT id, quantity::text AS quantity FROM ledger_entry ORDER BY id`,
    );
    expect(ledgerAfter.rows).toEqual(ledgerBefore.rows);
    const sequenceBackfill = await ownerPool.query<{
      missing_operations: string;
      invalid_sequences: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM ledger_entry entry
          WHERE entry.tenant_id = $1 AND NOT EXISTS (
            SELECT 1 FROM loyalty_fifo_operation operation
            WHERE operation.tenant_id = entry.tenant_id
              AND operation.account_id = entry.account_id
              AND operation.resource_id = entry.id
          )) AS missing_operations,
         (SELECT count(*)::text FROM (
            SELECT account_id FROM loyalty_fifo_operation
            WHERE tenant_id = $1 GROUP BY account_id
            HAVING min(sequence) <> 1 OR max(sequence) <> count(*)
              OR count(DISTINCT sequence) <> count(*)
          ) invalid) AS invalid_sequences`,
      [tenantId],
    );
    expect(sequenceBackfill.rows[0]).toEqual({
      missing_operations: '0',
      invalid_sequences: '0',
    });

    const backfilled = await ownerPool.query<{
      account_id: string;
      balance: string;
      remaining: string;
      unallocated_debt: string;
      expiring: string;
    }>(
      `SELECT account.id AS account_id, account.balance::text AS balance,
              COALESCE(sum(lot.granted_quantity - COALESCE(allocated.quantity, 0)), 0)::text AS remaining,
              COALESCE((SELECT sum(-debit.quantity - COALESCE(used.quantity, 0))
                FROM ledger_entry debit
                LEFT JOIN LATERAL (
                  SELECT sum(quantity)::bigint AS quantity FROM ledger_allocation
                  WHERE debit_entry_id = debit.id
                ) used ON true
                WHERE debit.account_id = account.id AND debit.entry_kind = 'DEBIT'), 0)::text
                AS unallocated_debt,
              count(lot.expires_at)::text AS expiring
       FROM loyalty_account account
       LEFT JOIN point_lot lot ON lot.tenant_id = account.tenant_id AND lot.account_id = account.id
       LEFT JOIN LATERAL (
         SELECT sum(quantity)::bigint AS quantity FROM ledger_allocation
         WHERE point_lot_id = lot.id
       ) allocated ON true
       WHERE account.tenant_id = $1
       GROUP BY account.id, account.balance ORDER BY account.balance DESC`,
      [tenantId],
    );
    expect(
      backfilled.rows.map(({ balance, remaining, unallocated_debt, expiring }) => ({
        balance,
        remaining,
        unallocatedDebt: unallocated_debt,
        expiring,
      })),
    ).toEqual([
      { balance: '10', remaining: '10', unallocatedDebt: '0', expiring: '0' },
      { balance: '0', remaining: '0', unallocatedDebt: '0', expiring: '0' },
      { balance: '-4', remaining: '0', unallocatedDebt: '4', expiring: '0' },
    ]);

    await expect(
      new PostgresLoyaltyHoldGateway(runtimePool, () => new Date(now.getTime() + 35_000)).create({
        tenantId,
        accountId: debtSource.accountId,
        sourceKey: `${prefix}:debt-hold`,
        quantity: 1n,
        expiresAt: new Date(now.getTime() + 60_000),
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_FIFO_DEBT_OUTSTANDING' });

    const creditedAt = new Date(now.getTime() + 40_000);
    await ledger.transaction(tenantId, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId,
          accountId: debtSource.accountId,
          entryKind: 'CREDIT',
          quantity: 5n,
          sourceKey: `${prefix}:future-credit`,
          occurredAt: creditedAt,
          recordedAt: creditedAt,
        }),
      ),
    );
    const reconciler = new PostgresLoyaltyReconciler(ownerPool);
    const first = await reconciler.reconcile(
      tenantId,
      debtSource.accountId,
      new Date(now.getTime() + 50_000),
    );
    const second = await reconciler.reconcile(
      tenantId,
      debtSource.accountId,
      new Date(now.getTime() + 60_000),
    );
    expect(first).toEqual({
      balance: 1n,
      available: 1n,
      debt: 0n,
      createdLots: 0,
      createdAllocations: 0,
    });
    expect(second).toEqual(first);

    const expiringVersionId = randomUUID();
    await ownerPool.query(
      `INSERT INTO program_version (
         id, tenant_id, program_id, version, mode, status, timezone, effective_from,
         expires_after_days, created_at, updated_at, published_at, retired_at
       ) VALUES ($1, $2, $3, 2, 'POINTS', 'DRAFT', 'UTC', $4, 30, $4, $4, NULL, NULL)`,
      [expiringVersionId, tenantId, programId, new Date(now.getTime() + 70_000)],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule (
         id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'QUALIFYING_ACTIVITY', $4, $5, $5)`,
      [
        randomUUID(),
        tenantId,
        expiringVersionId,
        { type: 'FIXED_POINTS', units: 10 },
        new Date(now.getTime() + 70_000),
      ],
    );
    await withTenantTransaction(runtimePool, tenantId, (client) =>
      client.query('SELECT fideleo_publish_program_version($1, $2, $3, 1, $4)', [
        tenantId,
        programId,
        expiringVersionId,
        new Date(now.getTime() + 70_000),
      ]),
    );
    const expiringOccurredAt = new Date(now.getTime() + 75_000);
    const expiringActivity = await new PostgresActivityCommandGateway(
      runtimePool,
      () => new Date(now.getTime() + 80_000),
    ).record({
      tenantId,
      idempotencyKey: `${prefix}:expiring-activity`,
      requestId: randomUUID(),
      actorRef: `staff-membership:${randomUUID()}`,
      membershipId: memberships.positive,
      storeId,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: `${prefix}:expiring-source`,
      occurredAt: expiringOccurredAt,
      observedMinor: null,
      currency: null,
    });
    const expiringLot = await ownerPool.query<{ id: string; expires_at: Date }>(
      `SELECT id, expires_at FROM point_lot WHERE credit_entry_id = $1`,
      [expiringActivity.result.ledgerEntryId],
    );
    expect(expiringLot.rows[0]?.expires_at).toEqual(
      new Date(expiringOccurredAt.getTime() + 30 * 24 * 60 * 60 * 1_000),
    );

    const expiresAt = expiringLot.rows[0]!.expires_at;
    const concurrentAdjustment = new PostgresLoyaltyAdjustmentCommandGateway(
      runtimePool,
      () => expiresAt,
    );
    const concurrentResults = await Promise.allSettled([
      new PostgresLoyaltyExpirationProcessor(workerPool).processDue(expiresAt, 100),
      ledger.transaction(tenantId, (transaction) =>
        transaction.postEntry(
          createLedgerEntry({
            id: randomUUID(),
            tenantId,
            accountId: expiringActivity.result.accountId,
            entryKind: 'DEBIT',
            quantity: -5n,
            sourceKey: `${prefix}:expiration-race-spend`,
            occurredAt: expiresAt,
            recordedAt: expiresAt,
          }),
        ),
      ),
      concurrentAdjustment.record({
        tenantId,
        idempotencyKey: `${prefix}:expiration-race-return`,
        requestId: randomUUID(),
        actorRef: `staff-membership:${randomUUID()}`,
        activityId: expiringActivity.result.activityId,
        kind: 'RETURN',
        sourceRef: `${prefix}:expiration-race-return`,
        quantity: 5n,
        reason: 'Concurrent expiration reconciliation coverage.',
      }),
    ]);
    expect(concurrentResults.every(({ status }) => status === 'fulfilled')).toBe(true);
    await new PostgresLoyaltyExpirationProcessor(workerPool).processDue(expiresAt, 100);
    const concurrentState = await ownerPool.query<{
      balance: string;
      ledger_sum: string;
      overallocated_lots: string;
      expiration_debits: string;
      expiration_events: string;
    }>(
      `SELECT account.balance::text AS balance,
              (SELECT sum(quantity)::text FROM ledger_entry
               WHERE account_id = account.id) AS ledger_sum,
              (SELECT count(*)::text FROM point_lot lot
               WHERE lot.account_id = account.id AND lot.granted_quantity <
                 COALESCE((SELECT sum(quantity) FROM ledger_allocation
                           WHERE point_lot_id = lot.id), 0)) AS overallocated_lots,
              (SELECT count(*)::text FROM ledger_entry
               WHERE account_id = account.id AND source_key LIKE 'expiration:%')
                AS expiration_debits,
              (SELECT count(*)::text FROM outbox_event event
               WHERE event.aggregate_id = $2 AND event.event_type = 'loyalty.expired')
                AS expiration_events
       FROM loyalty_account account WHERE account.id = $1`,
      [expiringActivity.result.accountId, expiringLot.rows[0]!.id],
    );
    expect(concurrentState.rows[0]).toMatchObject({
      balance: '0',
      ledger_sum: '0',
      overallocated_lots: '0',
      expiration_debits: '1',
      expiration_events: '1',
    });
  }, 30_000);
});
