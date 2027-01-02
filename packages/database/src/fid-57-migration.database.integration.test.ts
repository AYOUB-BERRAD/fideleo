import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';
import { runMigrations } from './migrations';

const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const suffix = randomUUID().replaceAll('-', '');
const upgradeDatabase = `fideleo_fid57_upgrade_${suffix}`;
const freshDatabase = `fideleo_fid57_fresh_${suffix}`;
const migrationsDirectory = path.resolve('packages/database/migrations');
const inDatabase = (value: string, database: string) => {
  const url = new URL(value);
  url.pathname = `/${database}`;
  return url.toString();
};

describe('FID-57 POS reconciliation migration', () => {
  const adminPool = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let upgradePool: Pool;
  let freshPool: Pool;
  let previousDirectory: string;
  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${upgradeDatabase}`);
    await adminPool.query(`CREATE DATABASE ${freshDatabase}`);
    upgradePool = new Pool({ connectionString: inDatabase(ownerUrl, upgradeDatabase) });
    freshPool = new Pool({ connectionString: inDatabase(ownerUrl, freshDatabase) });
    previousDirectory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid57-pre-'));
    const files = (await readdir(migrationsDirectory)).filter(
      (f) => f.endsWith('.sql') && f < '0028_',
    );
    await Promise.all(
      files.map((f) =>
        copyFile(path.join(migrationsDirectory, f), path.join(previousDirectory, f)),
      ),
    );
    expect((await runMigrations(upgradePool, previousDirectory)).applied.at(-1)).toBe(
      '0027_fid_56_pos_rate_bucket_cleanup.sql',
    );
  }, 60_000);
  afterAll(async () => {
    await closePoolsAndDropTestDatabase(adminPool, upgradeDatabase, [upgradePool]);
    await closePoolsAndDropTestDatabase(adminPool, freshDatabase, [freshPool]);
    await adminPool.end();
    await rm(previousDirectory, { recursive: true, force: true });
  });
  it('upgrades 0027 to 0028 and preserves an existing inbox', async () => {
    const tenant = randomUUID(),
      connection = randomUUID(),
      inbox = randomUUID(),
      quarantinedInbox = randomUUID(),
      conflict = randomUUID();
    await upgradePool.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'t',$2,'ACTIVE','fr-FR',$3,now(),now())`,
      [tenant, `fid57-${tenant.slice(0, 8)}`, { primaryColor: '#123ABC' }],
    );
    await upgradePool.query(
      `INSERT INTO pos_connection(id,tenant_id,provider_key,name,primary_secret_ref,status,created_at,updated_at) VALUES($1,$2,'CONTRACT_SIMULATOR','sim','POS_WEBHOOK_SECRET_TEST','ACTIVE',now(),now())`,
      [connection, tenant],
    );
    await upgradePool.query(
      `INSERT INTO pos_inbox(id,tenant_id,connection_id,external_event_id,event_type,payload_hash,event_payload,received_at,status) VALUES($1,$2,$3,'event-1','VisitObserved',$4,$5,now(),'RECEIVED')`,
      [
        inbox,
        tenant,
        connection,
        'a'.repeat(64),
        {
          schemaVersion: 1,
          eventId: 'event-1',
          type: 'VisitObserved',
          externalStoreRef: 'store-1',
          occurredAt: '2026-09-25T10:00:00Z',
          payload: { visitRef: 'visit-1' },
        },
      ],
    );
    await upgradePool.query(
      `INSERT INTO pos_inbox(id,tenant_id,connection_id,external_event_id,event_type,payload_hash,
         event_payload,received_at,status,quarantined_at,quarantine_reason)
       VALUES($1,$2,$3,'event-2','VisitObserved',$4,$5,now(),'QUARANTINED',now(),
         'PAYLOAD_HASH_CONFLICT')`,
      [
        quarantinedInbox,
        tenant,
        connection,
        'b'.repeat(64),
        {
          schemaVersion: 1,
          eventId: 'event-2',
          type: 'VisitObserved',
          externalStoreRef: 'store-2',
          occurredAt: '2026-09-25T10:00:00Z',
          payload: { visitRef: 'visit-2' },
        },
      ],
    );
    await upgradePool.query(
      `INSERT INTO pos_inbox_conflict(id,tenant_id,inbox_id,conflicting_payload_hash,observed_at,reason)
       VALUES($1,$2,$3,$4,now(),'PAYLOAD_HASH_CONFLICT')`,
      [conflict, tenant, quarantinedInbox, 'c'.repeat(64)],
    );
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [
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
    const rows = await upgradePool.query(
      `SELECT id,status,available_at IS NOT NULL available,processing_attempt_count
       FROM pos_inbox WHERE id=ANY($1::uuid[]) ORDER BY id`,
      [[inbox, quarantinedInbox]],
    );
    expect(rows.rows).toEqual(
      expect.arrayContaining([
        { id: inbox, status: 'RECEIVED', available: true, processing_attempt_count: 0 },
        {
          id: quarantinedInbox,
          status: 'QUARANTINED',
          available: true,
          processing_attempt_count: 0,
        },
      ]),
    );
    const claimed = await upgradePool.query<{ inbox_id: string }>(
      `SELECT inbox_id FROM fideleo_claim_pos_inbox('migration-proof',clock_timestamp(),
        interval '30 seconds',100)`,
    );
    expect(claimed.rows.some((row) => row.inbox_id === quarantinedInbox)).toBe(false);
    expect(
      (
        await upgradePool.query<{ count: string }>(
          'SELECT count(*)::text count FROM pos_inbox_conflict WHERE inbox_id=$1',
          [quarantinedInbox],
        )
      ).rows[0]?.count,
    ).toBe('1');
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
    expect(await runMigrations(upgradePool, migrationsDirectory, false)).toEqual({
      applied: [],
      pending: [],
    });
  }, 60_000);
  it('migrates fresh through current migrations with narrow FID-57 privileges', async () => {
    const result = await runMigrations(freshPool, migrationsDirectory);
    expect(result.applied.at(0)).toBe('0001_l0_baseline.sql');
    expect(result.applied.at(-1)).toBe('0066_fid_114_wallet_card_design.sql');
    const proof = await freshPool.query(`SELECT
      (SELECT relforcerowsecurity FROM pg_class WHERE oid='pos_store_mapping'::regclass) forced,
      has_table_privilege('fideleo_app','pos_store_mapping','INSERT') app_insert,
      has_table_privilege('fideleo_worker','pos_inbox','SELECT') worker_select,
      has_function_privilege('fideleo_worker','fideleo_claim_pos_inbox(text,timestamptz,interval,integer)','EXECUTE') worker_claim,
      has_function_privilege('public','fideleo_claim_pos_inbox(text,timestamptz,interval,integer)','EXECUTE') public_claim`);
    expect(proof.rows[0]).toEqual({
      forced: true,
      app_insert: false,
      worker_select: false,
      worker_claim: true,
      public_claim: false,
    });
  }, 60_000);
});
