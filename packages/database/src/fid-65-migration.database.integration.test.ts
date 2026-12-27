import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from './migrations';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';
import {
  PostgresWorkerObservabilityRepository,
  WORKER_COMPONENTS,
} from './operational-observability';

const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const appUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';

const targetUrl = (source: string, database: string) => {
  const target = new URL(source);
  target.pathname = `/${database}`;
  return target.toString();
};

const metrics = () =>
  Object.fromEntries(
    WORKER_COMPONENTS.map((component) => [component, { durationMs: 3, processed: 0 }]),
  ) as Record<(typeof WORKER_COMPONENTS)[number], { durationMs: number; processed: number }>;

describe('FID-65 additive worker observability migration', () => {
  for (const upgrade of [false, true]) {
    it(
      upgrade
        ? 'upgrades 0045 without changing prior migration checksums'
        : 'installs fresh with role-separated write/read functions and reruns cleanly',
      async () => {
        const admin = new Pool({ connectionString: migrationUrl });
        const database = `fid65_${randomUUID().replaceAll('-', '')}`;
        let owner: Pool | undefined;
        let app: Pool | undefined;
        let worker: Pool | undefined;
        let previousDirectory: string | undefined;
        let history: unknown[] = [];
        try {
          await admin.query(`CREATE DATABASE ${database}`);
          owner = new Pool({ connectionString: targetUrl(migrationUrl, database) });
          if (upgrade) {
            previousDirectory = await mkdtemp(path.join(tmpdir(), 'fid65-upgrade-'));
            const directory = path.resolve('packages/database/migrations');
            for (const filename of (await readdir(directory)).filter(
              (value) => value.endsWith('.sql') && value < '0046_',
            )) {
              await copyFile(
                path.join(directory, filename),
                path.join(previousDirectory, filename),
              );
            }
            await runMigrations(owner, previousDirectory);
            history = (
              await owner.query(
                'SELECT version,checksum FROM fideleo_schema_migrations ORDER BY version',
              )
            ).rows;
          }

          const applied = await runMigrations(owner, path.resolve('packages/database/migrations'));
          expect(applied.applied).toHaveLength(upgrade ? 18 : 63);
          expect(applied.applied.at(-1)).toBe('0063_fid_103_loyalty_account_deadlock.sql');
          await expect(
            runMigrations(owner, path.resolve('packages/database/migrations')),
          ).resolves.toEqual({ applied: [], pending: [] });
          if (upgrade) {
            expect(
              (
                await owner.query(
                  "SELECT version,checksum FROM fideleo_schema_migrations WHERE version<'0046' ORDER BY version",
                )
              ).rows,
            ).toEqual(history);
          }

          expect(
            (
              await owner.query(
                `SELECT
                  has_table_privilege('fideleo_app','worker_observation','SELECT') AS app_table,
                  has_table_privilege('fideleo_worker','worker_observation','SELECT') AS worker_table,
                  has_function_privilege('fideleo_app','fideleo_worker_operational_health(integer)','EXECUTE') AS app_health,
                  has_function_privilege('fideleo_worker','fideleo_worker_operational_health(integer)','EXECUTE') AS worker_health,
                  has_function_privilege('fideleo_app','fideleo_record_worker_observation(uuid,bigint,text,text,text,jsonb)','EXECUTE') AS app_write,
                  has_function_privilege('fideleo_worker','fideleo_record_worker_observation(uuid,bigint,text,text,text,jsonb)','EXECUTE') AS worker_write`,
              )
            ).rows[0],
          ).toEqual({
            app_table: false,
            worker_table: false,
            app_health: true,
            worker_health: false,
            app_write: false,
            worker_write: true,
          });

          app = new Pool({ connectionString: targetUrl(appUrl, database) });
          worker = new Pool({ connectionString: targetUrl(workerUrl, database) });
          const writer = new PostgresWorkerObservabilityRepository(worker);
          const reader = new PostgresWorkerObservabilityRepository(app);
          const instanceId = randomUUID();
          const beforeRecord = Date.now();
          await writer.record({
            instanceId,
            sequence: 1,
            status: 'RUNNING',
            failedComponent: null,
            failureCode: null,
            componentMetrics: metrics(),
          });
          const healthy = await reader.health(120_000);
          expect(healthy).toMatchObject({
            status: 'ok',
            code: 'WORKER_OK',
            failedComponent: null,
            runbookRef: 'OPS-WORKER-STALLED',
          });
          expect(Date.parse(healthy.observedAt!)).toBeGreaterThanOrEqual(beforeRecord - 1_000);
          expect(Date.parse(healthy.observedAt!)).toBeLessThanOrEqual(Date.now() + 1_000);
          await writer.record({
            instanceId,
            sequence: 2,
            status: 'FAILED',
            failedComponent: 'outbox',
            failureCode: 'OUTBOX_FAILED',
            componentMetrics: metrics(),
          });
          await expect(reader.health(120_000)).resolves.toMatchObject({
            status: 'degraded',
            code: 'WORKER_COMPONENT_FAILED',
            failedComponent: 'outbox',
            failureCode: 'OUTBOX_FAILED',
          });
          await expect(
            writer.record({
              instanceId,
              sequence: 2,
              status: 'RUNNING',
              failedComponent: null,
              failureCode: null,
              componentMetrics: metrics(),
            }),
          ).rejects.toThrow('WORKER_OBSERVATION_REJECTED');
        } finally {
          await closePoolsAndDropTestDatabase(
            admin,
            database,
            [app, worker, owner].filter((pool): pool is Pool => pool !== undefined),
          );
          await admin.end();
          if (previousDirectory) await rm(previousDirectory, { recursive: true, force: true });
        }
      },
      40_000,
    );
  }
});
