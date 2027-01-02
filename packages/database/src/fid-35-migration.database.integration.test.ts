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
const databaseName = `fideleo_fid35_upgrade_${randomUUID().replaceAll('-', '')}`;
const prefix = `fid35-upgrade-${randomUUID().slice(0, 8)}`;
const at = new Date('2038-01-01T00:00:00.000Z');

function inDatabase(connectionString: string, database: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

describe('FID-35 migration upgrade from FID-34', () => {
  const adminPool = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let ownerPool: Pool;
  let preFid35Directory: string;
  const migrationsDirectory = path.resolve('packages/database/migrations');

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    ownerPool = new Pool({ connectionString: inDatabase(ownerUrl, databaseName) });
    preFid35Directory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid35-pre-'));
    const filenames = (await readdir(migrationsDirectory)).filter(
      (filename) => filename.endsWith('.sql') && filename < '0018_',
    );
    await Promise.all(
      filenames.map((filename) =>
        copyFile(path.join(migrationsDirectory, filename), path.join(preFid35Directory, filename)),
      ),
    );
    const migrated = await runMigrations(ownerPool, preFid35Directory);
    expect(migrated.applied.at(-1)).toBe('0017_fid_34_reward_catalog_stock.sql');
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
      if (preFid35Directory) await rm(preFid35Directory, { recursive: true, force: true });
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 0) throw new AggregateError(errors, 'FID-35 migration teardown failed.');
  });

  it('preserves FID-34 catalogue data and applies 0018 exactly once', async () => {
    const tenantId = randomUUID();
    const programId = randomUUID();
    const rewardId = randomUUID();
    const versionId = randomUUID();
    const storeId = randomUUID();
    const stockId = randomUUID();
    await ownerPool.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at,suspended_at)
       VALUES($1,'FID-35 upgrade',$2,'ACTIVE','fr-FR',$3,$4,$4,NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, at],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Existing program','ACTIVE',$3,$3)`,
      [programId, tenantId, at],
    );
    await ownerPool.query(
      `INSERT INTO reward(id,tenant_id,program_id,name,status,revision,created_at,updated_at)
       VALUES($1,$2,$3,'Existing reward','ACTIVE',1,$4,$4)`,
      [rewardId, tenantId, programId, at],
    );
    await ownerPool.query(
      `INSERT INTO reward_version(
         id,tenant_id,reward_id,version,unit,status,description,cost_units,conditions,
         revision,valid_from,created_at,updated_at,published_at,retired_at,valid_to
       ) VALUES($1,$2,$3,1,'POINTS','DRAFT','Existing draft',42,$4,1,$5,$5,$5,NULL,NULL,NULL)`,
      [versionId, tenantId, rewardId, { kind: 'ALWAYS' }, at],
    );
    await ownerPool.query(
      `INSERT INTO store(
         id,tenant_id,name,code,timezone,status,google_review_url,hours,
         brand_config,version,created_at,updated_at,suspended_at
       ) VALUES($1,$2,'Existing store',$3,'UTC','ACTIVE',NULL,$4,NULL,1,$5,$5,NULL)`,
      [
        storeId,
        tenantId,
        prefix,
        Object.fromEntries(
          ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(
            (day) => [day, []],
          ),
        ),
        at,
      ],
    );
    await ownerPool.query(
      `INSERT INTO reward_store_stock(
         id,tenant_id,reward_id,store_id,mode,remaining_quantity,reserved_quantity,
         revision,created_at,updated_at
       ) VALUES($1,$2,$3,$4,'BOUNDED',7,2,1,$5,$5)`,
      [stockId, tenantId, rewardId, storeId, at],
    );

    const first = await runMigrations(ownerPool, migrationsDirectory);
    expect(first).toEqual({
      applied: [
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
    const second = await runMigrations(ownerPool, migrationsDirectory);
    const status = await runMigrations(ownerPool, migrationsDirectory, false);
    expect(second).toEqual({ applied: [], pending: [] });
    expect(status).toEqual({ applied: [], pending: [] });

    const preserved = await ownerPool.query<{
      reward_name: string;
      version_cost: string;
      remaining: string;
      reserved: string;
      grants: string;
    }>(
      `SELECT reward.name AS reward_name, version.cost_units::text AS version_cost,
              stock.remaining_quantity::text AS remaining,
              stock.reserved_quantity::text AS reserved,
              (SELECT count(*) FROM reward_grant)::text AS grants
         FROM reward
         JOIN reward_version version ON version.reward_id = reward.id
         JOIN reward_store_stock stock ON stock.reward_id = reward.id
        WHERE reward.id = $1`,
      [rewardId],
    );
    expect(preserved.rows).toEqual([
      {
        reward_name: 'Existing reward',
        version_cost: '42',
        remaining: '7',
        reserved: '2',
        grants: '0',
      },
    ]);
  }, 30_000);
});
