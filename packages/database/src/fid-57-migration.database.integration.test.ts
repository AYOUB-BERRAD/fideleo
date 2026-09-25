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
      inbox = randomUUID();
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
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: ['0028_fid_57_pos_mapping_reconciliation.sql'],
      pending: [],
    });
    const row = await upgradePool.query(
      `SELECT status,available_at IS NOT NULL available,processing_attempt_count FROM pos_inbox WHERE id=$1`,
      [inbox],
    );
    expect(row.rows[0]).toEqual({
      status: 'RECEIVED',
      available: true,
      processing_attempt_count: 0,
    });
    expect(await runMigrations(upgradePool, migrationsDirectory)).toEqual({
      applied: [],
      pending: [],
    });
    expect(await runMigrations(upgradePool, migrationsDirectory, false)).toEqual({
      applied: [],
      pending: [],
    });
  }, 60_000);
  it('migrates fresh through 0028 with narrow privileges', async () => {
    const result = await runMigrations(freshPool, migrationsDirectory);
    expect(result.applied.at(0)).toBe('0001_l0_baseline.sql');
    expect(result.applied.at(-1)).toBe('0028_fid_57_pos_mapping_reconciliation.sql');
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
