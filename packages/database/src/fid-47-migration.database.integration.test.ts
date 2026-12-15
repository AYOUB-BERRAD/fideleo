import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Pool } from 'pg';
import { describe, it, expect } from 'vitest';
import { runMigrations } from './migrations';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';
const url =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
describe('FID-47 additive migrations', () => {
  for (const upgrade of [false, true])
    it(
      upgrade ? 'upgrades0038, preserves data/functions and reruns' : 'fresh install and rerun',
      async () => {
        const admin = new Pool({ connectionString: url }),
          name = `fid47_${randomUUID().replaceAll('-', '')}`,
          target = new URL(url);
        target.pathname = '/' + name;
        let owner: Pool | undefined;
        let previous: string | undefined;
        try {
          await admin.query(`CREATE DATABASE ${name}`);
          owner = new Pool({ connectionString: target.toString() });
          const directory = path.resolve('packages/database/migrations');
          let originalFunction = '';
          if (upgrade) {
            previous = await mkdtemp(path.join(tmpdir(), 'fid47-pre-'));
            for (const file of (await readdir(directory)).filter(
              (file) => file.endsWith('.sql') && file < '0039_',
            ))
              await copyFile(path.join(directory, file), path.join(previous, file));
            await runMigrations(owner, previous);
            await owner.query(
              `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Preserved',$2,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',now(),now())`,
              [randomUUID(), name.replaceAll('_', '-')],
            );
            originalFunction = (
              await owner.query(
                "SELECT pg_get_functiondef('fideleo_reevaluate_membership_tier(uuid,uuid,timestamptz,text,uuid)'::regprocedure) AS value",
              )
            ).rows[0].value;
          }
          const result = await runMigrations(owner, directory);
          expect(result.applied).toHaveLength(upgrade ? 13 : 51);
          expect(
            result.applied.filter((name) => name.startsWith('0041_') || name.startsWith('0042_')),
          ).toEqual(['0041_fid_47_segments.sql', '0042_fid_47_segment_definition_guards.sql']);
          expect(await runMigrations(owner, directory)).toEqual({ applied: [], pending: [] });
          expect(await runMigrations(owner, directory, false)).toEqual({
            applied: [],
            pending: [],
          });
          if (upgrade) {
            expect((await owner.query('SELECT name FROM tenant')).rows).toEqual([
              { name: 'Preserved' },
            ]);
            expect(
              (
                await owner.query(
                  "SELECT pg_get_functiondef('fideleo_reevaluate_membership_tier(uuid,uuid,timestamptz,text,uuid)'::regprocedure) AS value",
                )
              ).rows[0].value,
            ).toBe(originalFunction);
          }
          expect(
            (
              await owner.query(
                "SELECT conname FROM pg_constraint WHERE conname IN ('segment_typed_definition','segment_revision_typed_definition')",
              )
            ).rows,
          ).toHaveLength(2);
          expect(
            (
              await owner.query(
                "SELECT has_table_privilege('fideleo_app','segment','UPDATE') AS update,has_table_privilege('fideleo_app','segment_revision','SELECT') AS audit,has_function_privilege('fideleo_worker','fideleo_save_segment(uuid,uuid,uuid,text,integer,jsonb)','EXECUTE') AS worker",
              )
            ).rows[0],
          ).toEqual({ update: false, audit: false, worker: false });
        } finally {
          await closePoolsAndDropTestDatabase(admin, name, owner ? [owner] : []);
          await admin.end();
          if (previous) await rm(previous, { recursive: true, force: true });
        }
      },
      30000,
    );
});
