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
const upgradeDatabase = `fideleo_fid74_upgrade_${suffix}`;
const freshDatabase = `fideleo_fid74_fresh_${suffix}`;
const migrationsDirectory = path.resolve('packages/database/migrations');
const inDatabase = (value: string, database: string) => {
  const url = new URL(value);
  url.pathname = `/${database}`;
  return url.toString();
};

describe('FID-74 merchant onboarding migration', () => {
  const adminPool = new Pool({ connectionString: inDatabase(ownerUrl, 'fideleo') });
  let upgradePool: Pool;
  let freshPool: Pool;
  let previousDirectory: string;

  beforeAll(async () => {
    await adminPool.query(`CREATE DATABASE ${upgradeDatabase}`);
    await adminPool.query(`CREATE DATABASE ${freshDatabase}`);
    upgradePool = new Pool({ connectionString: inDatabase(ownerUrl, upgradeDatabase) });
    freshPool = new Pool({ connectionString: inDatabase(ownerUrl, freshDatabase) });
    previousDirectory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid74-pre-'));
    const files = (await readdir(migrationsDirectory)).filter(
      (file) => file.endsWith('.sql') && file < '0029_',
    );
    await Promise.all(
      files.map((file) =>
        copyFile(path.join(migrationsDirectory, file), path.join(previousDirectory, file)),
      ),
    );
    expect((await runMigrations(upgradePool, previousDirectory)).applied.at(-1)).toBe(
      '0028_fid_57_pos_mapping_reconciliation.sql',
    );
  }, 60_000);

  afterAll(async () => {
    await closePoolsAndDropTestDatabase(adminPool, upgradeDatabase, [upgradePool]);
    await closePoolsAndDropTestDatabase(adminPool, freshDatabase, [freshPool]);
    await adminPool.end();
    await rm(previousDirectory, { recursive: true, force: true });
  });

  it('upgrades 0028 to 0029, resumes across sessions, and rejects stale writers', async () => {
    const tenantId = randomUUID();
    const onboardingId = randomUUID();
    const requestId = randomUUID();
    const storeId = randomUUID();
    const programId = randomUUID();
    const programVersionId = randomUUID();
    const rewardId = randomUUID();
    const rewardVersionId = randomUUID();
    await upgradePool.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at)
       VALUES($1,'Onboarding tenant',$2,'ACTIVE','fr-FR',$3,now(),now())`,
      [tenantId, `fid74-${tenantId.slice(0, 8)}`, { primaryColor: '#123ABC' }],
    );
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [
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
    await upgradePool.query('BEGIN');
    await upgradePool.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    const started = await upgradePool.query(
      'SELECT * FROM fideleo_get_or_create_merchant_onboarding($1,$2,$3,$4,now())',
      [tenantId, onboardingId, 'staff:test-owner', requestId],
    );
    expect(started.rows[0]).toMatchObject({
      id: onboardingId,
      version: '1',
      current_step: 'BRAND',
      draft_payload: { brand: { primaryColor: '#123ABC' } },
    });
    const replayedStart = await upgradePool.query(
      'SELECT * FROM fideleo_get_or_create_merchant_onboarding($1,$2,$3,$4,now())',
      [tenantId, randomUUID(), 'staff:second-owner', randomUUID()],
    );
    expect(replayedStart.rows[0]).toMatchObject({ id: onboardingId, version: '1' });
    const draft = {
      brand: { primaryColor: '#123ABC' },
      store: {
        name: 'Centre',
        code: 'centre',
        timezone: 'Africa/Nouakchott',
        hours: {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
      },
      program: {
        mode: 'POINTS',
        timezone: 'Africa/Nouakchott',
        pointsPerActivity: 12,
      },
      reward: {
        name: 'Café migration',
        description: 'Un café de test.',
        costUnits: '100',
        conditions: { kind: 'ALWAYS' },
        stock: { mode: 'BOUNDED', quantity: '20' },
      },
      teamDeferred: true,
    };
    const saved = await upgradePool.query(
      `SELECT * FROM fideleo_update_merchant_onboarding($1,$2,1,'STORE',$3,$4,now())`,
      [tenantId, onboardingId, draft, 'staff:test-owner'],
    );
    expect(saved.rows[0]).toMatchObject({ version: '2', current_step: 'STORE' });
    await upgradePool.query('COMMIT');

    await upgradePool.query('BEGIN');
    await upgradePool.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    const resumed = await upgradePool.query(
      'SELECT * FROM fideleo_get_merchant_onboarding($1,NULL)',
      [tenantId],
    );
    expect(resumed.rows[0]).toMatchObject({ id: onboardingId, version: '2', draft_payload: draft });
    await expect(
      upgradePool.query(
        `SELECT * FROM fideleo_update_merchant_onboarding($1,$2,1,'PROGRAM',$3,$4,now())`,
        [tenantId, onboardingId, draft, 'staff:stale-device'],
      ),
    ).rejects.toMatchObject({ code: 'P7402' });
    await upgradePool.query('ROLLBACK');

    await upgradePool.query('BEGIN');
    await upgradePool.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    await upgradePool.query(
      `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,brand_config,version,
         created_at,updated_at,suspended_at)
       VALUES($1,$2,'Centre','centre','Africa/Nouakchott','ACTIVE',$3,NULL,1,now(),now(),NULL)`,
      [storeId, tenantId, draft.store.hours],
    );
    await upgradePool.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
       VALUES($1,$2,'Programme','ACTIVE',now(),now())`,
      [programId, tenantId],
    );
    await upgradePool.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,
         expires_after_days,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','Africa/Nouakchott',now(),NULL,now(),now(),NULL,NULL)`,
      [programVersionId, tenantId, programId],
    );
    await upgradePool.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
       VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,now(),now())`,
      [randomUUID(), tenantId, programVersionId, { type: 'FIXED_POINTS', units: 12 }],
    );
    await upgradePool.query(
      `INSERT INTO reward(id,tenant_id,program_id,name,status,revision,created_at,updated_at)
       VALUES($1,$2,$3,'Café migration','ACTIVE',1,now(),now())`,
      [rewardId, tenantId, programId],
    );
    await upgradePool.query(
      `INSERT INTO reward_version(id,tenant_id,reward_id,version,unit,status,description,cost_units,
         conditions,revision,valid_from,valid_to,created_at,updated_at,published_at,retired_at)
       VALUES($1,$2,$3,1,'POINTS','DRAFT','Un café de test.',100,$4,1,now(),NULL,now(),now(),NULL,NULL)`,
      [rewardVersionId, tenantId, rewardId, { kind: 'ALWAYS' }],
    );
    await upgradePool.query(
      `INSERT INTO reward_store_stock(id,tenant_id,reward_id,store_id,mode,remaining_quantity,
         reserved_quantity,revision,created_at,updated_at)
       VALUES($1,$2,$3,$4,'BOUNDED',20,0,1,now(),now())`,
      [randomUUID(), tenantId, rewardId, storeId],
    );
    await upgradePool.query(
      `UPDATE merchant_onboarding
       SET store_id=$2,program_id=$3,program_version_id=$4,reward_id=$5,reward_version_id=$6
       WHERE tenant_id=$1 AND id=$7`,
      [tenantId, storeId, programId, programVersionId, rewardId, rewardVersionId, onboardingId],
    );
    const reserved = await upgradePool.query(
      `SELECT * FROM fideleo_reserve_merchant_onboarding_publication(
        $1,$2,2,$3,$4,$5,now())`,
      [tenantId, onboardingId, 'a'.repeat(64), 'staff:test-owner', randomUUID()],
    );
    expect(reserved.rows[0]).toMatchObject({
      version: '3',
      status: 'READY',
      publication_step: 'PUBLICATION_RESERVED',
      publication_snapshot_hash: 'a'.repeat(64),
    });
    await expect(
      upgradePool.query(
        `SELECT * FROM fideleo_update_merchant_onboarding($1,$2,3,'PROGRAM',$3,$4,now())`,
        [tenantId, onboardingId, draft, 'staff:other-device'],
      ),
    ).rejects.toMatchObject({ code: 'P7408' });
    await upgradePool.query('ROLLBACK');

    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
  }, 60_000);

  it('migrates fresh through 0029 with one active draft and narrow runtime rights', async () => {
    const result = await runMigrations(freshPool, migrationsDirectory);
    expect(result.applied.at(0)).toBe('0001_l0_baseline.sql');
    expect(result.applied.at(-1)).toBe('0066_fid_114_wallet_card_design.sql');
    const proof = await freshPool.query(`SELECT
      (SELECT relforcerowsecurity FROM pg_class WHERE oid='merchant_onboarding'::regclass) forced,
      has_table_privilege('fideleo_app','merchant_onboarding','INSERT') app_insert,
      has_table_privilege('fideleo_app','merchant_onboarding','UPDATE') app_update,
      has_function_privilege('fideleo_app','fideleo_get_or_create_merchant_onboarding(uuid,uuid,text,uuid,timestamptz)','EXECUTE') app_start,
      has_function_privilege('fideleo_app','fideleo_reserve_merchant_onboarding_publication(uuid,uuid,bigint,text,text,uuid,timestamptz)','EXECUTE') app_reserve,
      has_function_privilege('public','fideleo_update_merchant_onboarding(uuid,uuid,bigint,text,jsonb,text,timestamptz)','EXECUTE') public_update`);
    expect(proof.rows[0]).toEqual({
      forced: true,
      app_insert: false,
      app_update: false,
      app_start: true,
      app_reserve: true,
      public_update: false,
    });
    expect(await runMigrations(freshPool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
  }, 60_000);
});
