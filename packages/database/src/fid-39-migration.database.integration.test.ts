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
const databaseName = `fideleo_fid39_upgrade_${randomUUID().replaceAll('-', '')}`;

function inDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

describe('FID-39 Customer loyalty history migration upgrade from 0023', () => {
  const adminPool = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let ownerPool: Pool;
  let previousDirectory: string;
  const migrationsDirectory = path.resolve('packages/database/migrations');

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    ownerPool = new Pool({ connectionString: inDatabase(ownerUrl, databaseName) });
    previousDirectory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid39-pre-'));
    const filenames = (await readdir(migrationsDirectory)).filter(
      (filename) => filename.endsWith('.sql') && filename < '0024_',
    );
    await Promise.all(
      filenames.map((filename) =>
        copyFile(path.join(migrationsDirectory, filename), path.join(previousDirectory, filename)),
      ),
    );
    const migrated = await runMigrations(ownerPool, previousDirectory);
    expect(migrated.applied.at(-1)).toBe('0023_fid_38_customer_merchant_directory.sql');
  }, 30_000);

  afterAll(async () => {
    const errors: unknown[] = [];
    try {
      await closePoolsAndDropTestDatabase(adminPool, databaseName, ownerPool ? [ownerPool] : []);
    } catch (error) {
      errors.push(error);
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
    if (errors.length) throw new AggregateError(errors, 'FID-39 migration teardown failed.');
  });

  it('preserves data, restricts runtime functions and reruns with no pending migration', async () => {
    const tenantId = randomUUID();
    await ownerPool.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID-39 existing tenant',$2,'ACTIVE','fr-FR',$3,clock_timestamp(),clock_timestamp(),NULL)`,
      [tenantId, `fid39-upgrade-${tenantId.slice(0, 8)}`, { primaryColor: '#123ABC' }],
    );
    expect(await runMigrations(ownerPool, migrationsDirectory)).toEqual({
      applied: [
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
    const proof = await ownerPool.query<{
      tenants: string;
      position_function: string;
      history_function: string;
      public_position: boolean;
      app_position: boolean;
      public_history: boolean;
      app_history: boolean;
    }>(
      `SELECT
       (SELECT count(*) FROM tenant WHERE id=$1)::text tenants,
       to_regprocedure('fideleo_customer_loyalty_position(uuid,uuid,timestamptz)')::text position_function,
       to_regprocedure('fideleo_list_customer_loyalty_history(uuid,uuid,integer,timestamptz,uuid)')::text history_function,
       has_function_privilege('public','fideleo_customer_loyalty_position(uuid,uuid,timestamptz)','EXECUTE') public_position,
       has_function_privilege('fideleo_app','fideleo_customer_loyalty_position(uuid,uuid,timestamptz)','EXECUTE') app_position,
       has_function_privilege('public','fideleo_list_customer_loyalty_history(uuid,uuid,integer,timestamptz,uuid)','EXECUTE') public_history,
       has_function_privilege('fideleo_app','fideleo_list_customer_loyalty_history(uuid,uuid,integer,timestamptz,uuid)','EXECUTE') app_history`,
      [tenantId],
    );
    expect(proof.rows[0]).toEqual({
      tenants: '1',
      position_function: 'fideleo_customer_loyalty_position(uuid,uuid,timestamp with time zone)',
      history_function:
        'fideleo_list_customer_loyalty_history(uuid,uuid,integer,timestamp with time zone,uuid)',
      public_position: false,
      app_position: true,
      public_history: false,
      app_history: true,
    });
  }, 30_000);
});
