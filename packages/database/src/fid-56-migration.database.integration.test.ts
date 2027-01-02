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
const upgradeDatabase = `fideleo_fid56_upgrade_${suffix}`;
const freshDatabase = `fideleo_fid56_fresh_${suffix}`;
const migrationsDirectory = path.resolve('packages/database/migrations');

function inDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

describe('FID-56 POS webhook inbox migration', () => {
  const adminPool = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let upgradePool: Pool;
  let freshPool: Pool;
  let previousDirectory: string;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${upgradeDatabase}`);
    await adminPool.query(`CREATE DATABASE ${freshDatabase}`);
    upgradePool = new Pool({ connectionString: inDatabase(ownerUrl, upgradeDatabase) });
    freshPool = new Pool({ connectionString: inDatabase(ownerUrl, freshDatabase) });
    previousDirectory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid56-pre-'));
    const filenames = (await readdir(migrationsDirectory)).filter(
      (filename) => filename.endsWith('.sql') && filename < '0027_',
    );
    await Promise.all(
      filenames.map((filename) =>
        copyFile(path.join(migrationsDirectory, filename), path.join(previousDirectory, filename)),
      ),
    );
    const migrated = await runMigrations(upgradePool, previousDirectory);
    expect(migrated.applied.at(-1)).toBe('0026_fid_56_pos_webhook_inbox.sql');
  }, 60_000);

  afterAll(async () => {
    const errors: unknown[] = [];
    for (const [database, pools] of [
      [upgradeDatabase, upgradePool ? [upgradePool] : []],
      [freshDatabase, freshPool ? [freshPool] : []],
    ] as const) {
      try {
        await closePoolsAndDropTestDatabase(adminPool, database, [...pools]);
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await adminPool.end();
    } catch (error) {
      errors.push(error);
    }
    try {
      if (previousDirectory) await rm(previousDirectory, { recursive: true, force: true });
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, 'FID-56 migration teardown failed.');
  });

  it('upgrades 0026 through current migrations, preserves data and reruns with no pending migration', async () => {
    const tenantId = randomUUID();
    await upgradePool.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID-56 existing tenant',$2,'ACTIVE','fr-FR',$3,clock_timestamp(),clock_timestamp(),NULL)`,
      [tenantId, `fid56-upgrade-${tenantId.slice(0, 8)}`, { primaryColor: '#123ABC' }],
    );
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [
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
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
    expect(await runMigrations(upgradePool, migrationsDirectory, false)).toEqual({
      applied: [],
      pending: [],
    });
    const proof = await upgradePool.query<{
      tenants: string;
      inbox_table: string;
      resolve_function: string;
      public_execute: boolean;
      app_execute: boolean;
      quota_public_execute: boolean;
      quota_app_execute: boolean;
      app_table_select: boolean;
      app_table_insert: boolean;
      app_bucket_delete: boolean;
      rls_forced: boolean;
    }>(
      `SELECT
       (SELECT count(*) FROM tenant WHERE id=$1)::text tenants,
       to_regclass('pos_inbox')::text inbox_table,
       to_regprocedure('fideleo_resolve_active_pos_connection(uuid)')::text resolve_function,
       has_function_privilege('public','fideleo_receive_pos_event(uuid,uuid,uuid,uuid,text,text,text,jsonb,timestamptz)','EXECUTE') public_execute,
       has_function_privilege('fideleo_app','fideleo_receive_pos_event(uuid,uuid,uuid,uuid,text,text,text,jsonb,timestamptz)','EXECUTE') app_execute,
       has_function_privilege('public','fideleo_consume_pos_ingress_quota(uuid,uuid,timestamptz,integer,integer)','EXECUTE') quota_public_execute,
       has_function_privilege('fideleo_app','fideleo_consume_pos_ingress_quota(uuid,uuid,timestamptz,integer,integer)','EXECUTE') quota_app_execute,
       has_table_privilege('fideleo_app','pos_inbox','SELECT') app_table_select,
       has_table_privilege('fideleo_app','pos_inbox','INSERT') app_table_insert,
       has_table_privilege('fideleo_app','pos_ingress_rate_bucket','DELETE') app_bucket_delete,
       (SELECT relforcerowsecurity FROM pg_class WHERE oid='pos_inbox'::regclass) rls_forced`,
      [tenantId],
    );
    expect(proof.rows[0]).toEqual({
      tenants: '1',
      inbox_table: 'pos_inbox',
      resolve_function: 'fideleo_resolve_active_pos_connection(uuid)',
      public_execute: false,
      app_execute: true,
      quota_public_execute: false,
      quota_app_execute: true,
      app_table_select: false,
      app_table_insert: false,
      app_bucket_delete: false,
      rls_forced: true,
    });
  }, 60_000);

  it('migrates a fresh database from 0001 through current migrations and reruns cleanly', async () => {
    const result = await runMigrations(freshPool, migrationsDirectory);
    expect(result.applied.at(0)).toBe('0001_l0_baseline.sql');
    expect(result.applied.at(-1)).toBe('0066_fid_114_wallet_card_design.sql');
    expect(result.pending).toEqual([]);
    expect(await runMigrations(freshPool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
    expect(await runMigrations(freshPool, migrationsDirectory, false)).toEqual({
      applied: [],
      pending: [],
    });
  }, 60_000);
});
