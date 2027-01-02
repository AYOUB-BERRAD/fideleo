import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TierReevaluationConflictError } from '@fideleo/domain';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';
import { runMigrations } from './migrations';
import { PostgresTierReevaluationProcessor } from './tiers';

const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const appUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const databaseName = `fideleo_fid42_concurrency_${randomUUID().replaceAll('-', '')}`;
const migrationName = '0040_fid_42_tier_worker_lock_order.sql';
const memberA = '11111111-1111-4111-8111-111111111111';
const memberB = '22222222-2222-4222-8222-222222222222';
const tenantId = randomUUID(),
  programId = randomUUID(),
  versionId = randomUUID();
const base = '2025-01-01T00:00:00Z',
  asOf = '2025-03-01T00:00:00Z';
const barrierId = 9424601;
function inDatabase(connectionString: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${databaseName}`;
  return url.toString();
}
function outcome<T>(query: Promise<T>) {
  return query.then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

describe('FID-42 worker lock ordering and additive upgrade', () => {
  const admin = new Pool({ connectionString: ownerUrl });
  let owner: Pool, seed: Pool, due: Pool, runtime: Pool;
  let previousDirectory: string;
  const directory = path.resolve('packages/database/migrations');
  const processor = () => new PostgresTierReevaluationProcessor(due);

  async function waitForLock(application: string, event: string) {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const result = await owner.query(
        'SELECT wait_event FROM pg_stat_activity WHERE datname=$1 AND application_name=$2',
        [databaseName, application],
      );
      if (result.rows.some((row) => row.wait_event === event)) return;
      await delay(20);
    }
    throw new Error(`Missing concurrency barrier: ${application}/${event}`);
  }
  async function resetDue() {
    await owner.query(`UPDATE tier_reevaluation_backfill
      SET after_tenant_id=NULL,after_membership_id=NULL,completed=false`);
    await owner.query(
      `UPDATE tier_reevaluation_state
      SET next_reevaluation_at=CASE WHEN membership_id=$1 THEN '2025-02-02'::timestamptz
      ELSE '2025-02-01'::timestamptz END`,
      [memberA],
    );
  }
  async function cursor() {
    return (
      await owner.query(`SELECT after_membership_id, completed FROM tier_reevaluation_backfill`)
    ).rows[0];
  }
  async function assertSingleAssignmentsAndEvents() {
    const result = await owner.query(`SELECT
      (SELECT count(*)::int FROM tier_assignment WHERE ends_at IS NULL) AS active,
      (SELECT count(*)::int FROM tier_assignment) AS history,
      (SELECT count(*)::int FROM outbox_event WHERE event_type='tier.changed') AS events`);
    expect(result.rows[0]).toEqual({ active: 2, history: 2, events: 2 });
  }
  async function holdBarrier() {
    const client = await owner.connect();
    await client.query('SELECT pg_advisory_lock($1)', [barrierId]);
    return client;
  }
  async function releaseBarrier(client: PoolClient) {
    await client.query('SELECT pg_advisory_unlock($1)', [barrierId]);
  }

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${databaseName}`);
    owner = new Pool({ connectionString: inDatabase(ownerUrl) });
    seed = new Pool({
      connectionString: inDatabase(workerUrl),
      application_name: 'fid42_seed',
      statement_timeout: 5000,
    });
    due = new Pool({
      connectionString: inDatabase(workerUrl),
      application_name: 'fid42_due',
      statement_timeout: 5000,
    });
    runtime = new Pool({
      connectionString: inDatabase(appUrl),
      application_name: 'fid42_publish',
      statement_timeout: 5000,
    });
    previousDirectory = await mkdtemp(path.join(tmpdir(), 'fideleo-fid42-baseline-'));
    await Promise.all(
      (await readdir(directory))
        .filter((file) => file.endsWith('.sql') && file < '0039_')
        .map((file) => copyFile(path.join(directory, file), path.join(previousDirectory, file))),
    );
    expect((await runMigrations(owner, previousDirectory)).applied).toHaveLength(38);
    await owner.query(
      `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at)
      VALUES($1,'Worker proof',$2,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',$3,$3)`,
      [tenantId, databaseName.replaceAll('_', '-'), base],
    );
    for (const member of [memberA, memberB]) {
      const customer = randomUUID();
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at)
        VALUES($1,'workos',$2,'proof@example.test',$3,'ACTIVE',$3,$3)`,
        [customer, randomUUID(), base],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at)
        VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
        [member, tenantId, customer, base],
      );
    }
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at)
      VALUES($1,$2,'Proof','ACTIVE',$3,$3)`,
      [programId, tenantId, base],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at)
      VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [versionId, tenantId, programId, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
      VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), tenantId, versionId, base],
    );
    await owner.query(
      `INSERT INTO tier_definition(id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,created_at,updated_at)
      VALUES($1,$2,$3,1,'Bronze',0,365,'{"rewardGrants":[]}',$4,$4)`,
      [randomUUID(), tenantId, versionId, base],
    );
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      await client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenantId,
        programId,
        versionId,
        base,
      ]);
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    for (const member of [memberA, memberB]) {
      await owner.query(
        `INSERT INTO tier_reevaluation_state(tenant_id,membership_id,program_id,program_version_id,next_reevaluation_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$5)`,
        [tenantId, member, programId, versionId, base],
      );
    }
    // Only instrumentation: pause the seed's second UPSERT without replacing production functions.
    await owner.query(`CREATE FUNCTION test_pause_tier_seed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF current_setting('application_name')='fid42_seed' AND NEW.membership_id='${memberB}'::uuid
      THEN PERFORM pg_advisory_xact_lock(${barrierId}); END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_pause_tier_seed BEFORE INSERT ON tier_reevaluation_state
      FOR EACH ROW EXECUTE FUNCTION test_pause_tier_seed()`);
  }, 30_000);

  afterAll(async () => {
    try {
      await closePoolsAndDropTestDatabase(
        admin,
        databaseName,
        [owner, seed, due, runtime].filter(Boolean),
      );
    } finally {
      await admin.end();
      if (previousDirectory) await rm(previousDirectory, { recursive: true, force: true });
    }
  });

  it('reproduces the original 40P01 on 0038 and rolls the victim back atomically', async () => {
    await resetDue();
    const barrier = await holdBarrier();
    let first: ReturnType<typeof outcome> | undefined,
      second: ReturnType<typeof outcome> | undefined;
    try {
      first = outcome(
        seed.query('SELECT * FROM fideleo_process_due_tier_reevaluations($1,100)', [asOf]),
      );
      await waitForLock('fid42_seed', 'advisory');
      second = outcome(
        due.query('SELECT * FROM fideleo_process_due_tier_reevaluations($1,100)', [asOf]),
      );
      await waitForLock('fid42_due', 'transactionid');
      await releaseBarrier(barrier);
      const results = await Promise.all([first, second]);
      expect(results.filter((result) => !result.ok)).toHaveLength(1);
      expect(results.find((result) => !result.ok)).toMatchObject({ error: { code: '40P01' } });
      // The surviving batch and a replay converge; the aborted batch left no partial history/event.
      await due.query('SELECT * FROM fideleo_process_due_tier_reevaluations($1,100)', [asOf]);
      await assertSingleAssignmentsAndEvents();
    } finally {
      await releaseBarrier(barrier);
      barrier.release();
      await Promise.all([first, second]);
    }
  }, 15_000);

  it('upgrades existing data, keeps worker-only entry points, and reruns cleanly', async () => {
    const before = await owner.query(
      'SELECT * FROM tier_reevaluation_state ORDER BY membership_id',
    );
    const preservedSql = `SELECT filename,checksum,
      pg_get_functiondef('fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer)'::regprocedure) AS timeline
      FROM fideleo_schema_migrations WHERE version='0038'`;
    const preserved = await owner.query(preservedSql);
    expect(preserved.rows).toHaveLength(1);
    const migration = await runMigrations(owner, directory);
    expect(migration.applied).toEqual([
      '0039_fid_46_tier_history_freshness.sql',
      migrationName,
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
    ]);
    expect((await owner.query(preservedSql)).rows).toEqual(preserved.rows);
    expect(await runMigrations(owner, directory)).toEqual({ applied: [], pending: [] });
    expect(await runMigrations(owner, directory, false)).toEqual({ applied: [], pending: [] });
    expect(
      (await owner.query('SELECT * FROM tier_reevaluation_state ORDER BY membership_id')).rows,
    ).toEqual(before.rows);
    for (const fn of [
      'fideleo_prepare_tier_reevaluations',
      'fideleo_process_due_tier_reevaluations',
    ]) {
      const signature = `${fn}(timestamptz,integer)`;
      const acl = await owner.query(
        `SELECT has_function_privilege('public',$1,'EXECUTE') AS public,
        has_function_privilege('fideleo_app',$1,'EXECUTE') AS app,
        has_function_privilege('fideleo_worker',$1,'EXECUTE') AS worker`,
        [signature],
      );
      expect(acl.rows[0]).toEqual({ public: false, app: false, worker: true });
      await expect(owner.query(`SELECT ${fn}($1,1)`, [asOf])).rejects.toMatchObject({
        code: 'P4201',
      });
      await expect(due.query(`SELECT ${fn}($1,NULL)`, [asOf])).rejects.toMatchObject({
        code: 'P4201',
      });
    }
    await expect(
      due.query('SELECT fideleo_seed_tier_reevaluation_backfill($1,1)', [asOf]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(due.query('SELECT * FROM tier_reevaluation_state')).rejects.toMatchObject({
      code: '42501',
    });
    await assertSingleAssignmentsAndEvents();
  }, 30_000);

  it('interleaves seed and due workers with reversed due order without deadlock or duplicate changes', async () => {
    await resetDue();
    const barrier = await holdBarrier();
    let first: ReturnType<typeof outcome> | undefined;
    try {
      first = outcome(seed.query('SELECT fideleo_prepare_tier_reevaluations($1,100)', [asOf]));
      await waitForLock('fid42_seed', 'advisory');
      // Both Membership locks precede state locks, so due must skip them rather than wait.
      expect(
        (await due.query('SELECT * FROM fideleo_process_due_tier_reevaluations($1,100)', [asOf]))
          .rows,
      ).toEqual([{ claimed: 0, changed: 0 }]);
      await releaseBarrier(barrier);
      expect(await first).toMatchObject({ ok: true });
      const results = await Promise.all([
        processor().processDue(new Date(asOf), 100),
        processor().processDue(new Date(asOf), 100),
      ]);
      expect(results.reduce((sum, row) => sum + row.claimed, 0)).toBe(2);
      expect(results.reduce((sum, row) => sum + row.changed, 0)).toBe(0);
      await assertSingleAssignmentsAndEvents();
    } finally {
      await releaseBarrier(barrier);
      barrier.release();
      await first;
    }
  }, 15_000);

  it('retains the cursor before a busy member and later completes the bounded backfill', async () => {
    await resetDue();
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM membership WHERE id=$1 FOR UPDATE', [memberB]);
      expect(
        (await due.query('SELECT fideleo_prepare_tier_reevaluations($1,100) AS scheduled', [asOf]))
          .rows[0],
      ).toEqual({ scheduled: 1 });
      expect(await cursor()).toEqual({ after_membership_id: memberA, completed: false });
      await client.query('COMMIT');
      expect(
        (await due.query('SELECT fideleo_prepare_tier_reevaluations($1,1) AS scheduled', [asOf]))
          .rows[0],
      ).toEqual({ scheduled: 1 });
      expect(await cursor()).toEqual({ after_membership_id: memberB, completed: false });
      await due.query('SELECT fideleo_prepare_tier_reevaluations($1,1)', [asOf]);
      expect(await cursor()).toEqual({ after_membership_id: memberB, completed: true });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it.each(['loyalty_program', 'program_version'] as const)(
    'never waits for a locked %s while holding the backfill singleton',
    async (table) => {
      await resetDue();
      const client = await runtime.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        await client.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [
          table === 'loyalty_program' ? programId : versionId,
        ]);
        expect(
          (
            await due.query('SELECT fideleo_prepare_tier_reevaluations($1,100) AS scheduled', [
              asOf,
            ])
          ).rows[0],
        ).toEqual({ scheduled: 0 });
        expect(await cursor()).toEqual({ after_membership_id: null, completed: false });
        await client.query('COMMIT');
        expect(
          (
            await due.query('SELECT fideleo_prepare_tier_reevaluations($1,100) AS scheduled', [
              asOf,
            ])
          ).rows[0],
        ).toEqual({ scheduled: 2 });
        expect(await cursor()).toEqual({ after_membership_id: memberB, completed: true });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    },
  );

  it('allows publication to reset the cursor while due evaluation waits on its program', async () => {
    const nextVersion = randomUUID();
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at)
      VALUES($1,$2,$3,2,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [nextVersion, tenantId, programId, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at)
      VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), tenantId, nextVersion, base],
    );
    await resetDue();
    await due.query('SELECT fideleo_prepare_tier_reevaluations($1,100)', [asOf]);
    const publisher = await runtime.connect();
    let processing: ReturnType<typeof outcome> | undefined;
    const afterPublication = '2025-03-02T00:00:00Z';
    try {
      await publisher.query('BEGIN');
      await publisher.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      // Mirrors the application's lock taken before publishDraft calls the SQL primitive.
      await publisher.query('SELECT id FROM loyalty_program WHERE id=$1 FOR UPDATE', [programId]);
      processing = outcome(processor().processDue(new Date(afterPublication), 100));
      await waitForLock('fid42_due', 'transactionid');
      await publisher.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
        tenantId,
        programId,
        nextVersion,
        '2025-03-01T12:00:00Z',
      ]);
      await publisher.query('COMMIT');
      expect(await processing).toMatchObject({ ok: true });
      expect(await cursor()).toEqual({ after_membership_id: null, completed: false });
      await processor().processDue(new Date(afterPublication), 100);
      expect(await cursor()).toEqual({ after_membership_id: memberB, completed: true });
      expect(
        (await owner.query('SELECT DISTINCT program_version_id FROM tier_reevaluation_state')).rows,
      ).toEqual([{ program_version_id: nextVersion }]);
      expect(
        (
          await owner.query(
            'SELECT count(*)::int AS active FROM tier_assignment WHERE ends_at IS NULL',
          )
        ).rows[0],
      ).toEqual({ active: 0 });
    } finally {
      await publisher.query('ROLLBACK');
      publisher.release();
      await processing;
    }
  }, 15_000);

  it('maps only rolled-back database deadlocks in both phases and preserves due work for retry', async () => {
    // Inject a one-shot SQLSTATE after a write. The sequence survives rollback, the write must not.
    await owner.query(`CREATE TABLE test_tier_retry_write(id integer);
      CREATE SEQUENCE test_tier_retry_attempt;
      CREATE OR REPLACE FUNCTION fideleo_process_due_tier_reevaluations(input_now timestamptz,input_limit integer)
      RETURNS TABLE(claimed integer,changed integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
      BEGIN INSERT INTO public.test_tier_retry_write VALUES(1);
      IF nextval('public.test_tier_retry_attempt')=1 THEN RAISE EXCEPTION 'private SQL data' USING ERRCODE='40P01'; END IF;
      RETURN QUERY SELECT 1,0; END $$;`);
    await expect(processor().processDue(new Date(asOf), 1)).rejects.toBeInstanceOf(
      TierReevaluationConflictError,
    );
    expect(
      (await owner.query('SELECT count(*)::int AS count FROM test_tier_retry_write')).rows[0],
    ).toEqual({ count: 0 });
    await expect(processor().processDue(new Date(asOf), 1)).resolves.toEqual({
      claimed: 1,
      changed: 0,
    });
    expect(
      (await owner.query('SELECT count(*)::int AS count FROM test_tier_retry_write')).rows[0],
    ).toEqual({ count: 1 });
    await owner.query(`CREATE OR REPLACE FUNCTION fideleo_prepare_tier_reevaluations(input_now timestamptz,input_limit integer)
      RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
      BEGIN RAISE EXCEPTION 'private SQL data' USING ERRCODE='40P01'; END $$;`);
    await expect(processor().processDue(new Date(asOf), 1)).rejects.toBeInstanceOf(
      TierReevaluationConflictError,
    );
    // Preparation failed, so evaluation was never called.
    expect(
      (await owner.query('SELECT count(*)::int AS count FROM test_tier_retry_write')).rows[0],
    ).toEqual({ count: 1 });
    await owner.query(`CREATE OR REPLACE FUNCTION fideleo_prepare_tier_reevaluations(input_now timestamptz,input_limit integer)
      RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
      BEGIN RAISE EXCEPTION 'permanent failure' USING ERRCODE='23514'; END $$;`);
    await expect(processor().processDue(new Date(asOf), 1)).rejects.toMatchObject({
      code: '23514',
    });
  });
});
