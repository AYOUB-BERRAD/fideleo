import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { describe, it, expect } from 'vitest';
import { runMigrations } from './migrations';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';
const url =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
describe('FID-73 additive migration', () => {
  for (const upgrade of [false, true])
    it(
      upgrade
        ? 'upgrades0043 preserving existing private rows, functions and checksums'
        : 'installs45 fresh, FORCE RLS and reruns idempotently',
      async () => {
        const admin = new Pool({ connectionString: url }),
          name = 'fid73_' + randomUUID().replaceAll('-', ''),
          target = new URL(url);
        target.pathname = '/' + name;
        let owner: Pool | undefined, previous: string | undefined;
        let history: unknown[] = [],
          functions: unknown[] = [];
        const customer = randomUUID(),
          directory = path.resolve('packages/database/migrations');
        try {
          await admin.query(`CREATE DATABASE ${name}`);
          owner = new Pool({ connectionString: target.toString() });
          if (upgrade) {
            previous = await mkdtemp(path.join(tmpdir(), 'fid73-upgrade-'));
            for (const file of (await readdir(directory)).filter(
              (f) => f.endsWith('.sql') && f < '0044_',
            ))
              await copyFile(path.join(directory, file), path.join(previous, file));
            await runMigrations(owner, previous);
            history = (
              await owner.query(
                'SELECT version,checksum FROM fideleo_schema_migrations ORDER BY version',
              )
            ).rows;
            functions = (
              await owner.query(
                "SELECT oid::regprocedure::text AS name,md5(pg_get_functiondef(oid)) AS digest FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f' AND proname<>'fideleo_ensure_loyalty_account' ORDER BY oid::regprocedure::text",
              )
            ).rows;
            await owner.query(
              `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,'private@example.test',now(),'ACTIVE',now(),now())`,
              [customer],
            );
          }
          const applied = await runMigrations(owner, directory);
          expect(applied.applied).toHaveLength(upgrade ? 21 : 64);
          expect(applied.applied.at(-1)).toBe('0064_fid_107_customer_contact_import.sql');
          expect(await runMigrations(owner, directory)).toEqual({ applied: [], pending: [] });
          expect(await runMigrations(owner, directory, false)).toEqual({
            applied: [],
            pending: [],
          });
          const rls = (
            await owner.query(
              "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relkind='r' AND relname LIKE 'directory_%'",
            )
          ).rows;
          expect(rls).toHaveLength(3);
          expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
          expect(
            (
              await owner.query(
                "SELECT has_table_privilege('fideleo_app','directory_store_publication','SELECT') raw,has_table_privilege('fideleo_worker','directory_publication_audit','INSERT') worker",
              )
            ).rows[0],
          ).toEqual({ raw: false, worker: false });
          expect(
            (await owner.query('SELECT count(*)::int n FROM directory_store_publication')).rows[0]
              .n,
          ).toBe(0);
          if (upgrade) {
            expect(
              (
                await owner.query(
                  "SELECT version,checksum FROM fideleo_schema_migrations WHERE version<'0044' ORDER BY version",
                )
              ).rows,
            ).toEqual(history);
            expect(
              (
                await owner.query(
                  "SELECT oid::regprocedure::text AS name,md5(pg_get_functiondef(oid)) AS digest FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f' AND proname<>'fideleo_ensure_loyalty_account' AND proname NOT LIKE 'fideleo%_directory%' AND proname NOT LIKE 'fideleo%campaign%' AND proname NOT LIKE 'fideleo%email%' AND proname NOT LIKE 'fideleo%wallet_card%' AND proname NOT LIKE 'fideleo%terminal%' AND proname NOT LIKE 'fideleo%merchant_signup%' AND proname NOT LIKE 'fideleo_platform%' AND proname NOT LIKE 'fideleo%withdrawal%' AND proname NOT LIKE 'fideleo_business_results%' AND proname NOT LIKE 'fideleo%birthday%' AND proname NOT LIKE 'fideleo_wallet_consent%' AND proname NOT LIKE 'fideleo%merchant_message%' AND proname NOT LIKE 'fideleo%customer_contact%' AND proname NOT IN ('fideleo_record_worker_observation','fideleo_worker_operational_health') ORDER BY oid::regprocedure::text",
                )
              ).rows,
            ).toEqual(functions);
            expect(
              (await owner.query('SELECT verified_email FROM customer WHERE id=$1', [customer]))
                .rows,
            ).toEqual([{ verified_email: 'private@example.test' }]);
          }
        } finally {
          await closePoolsAndDropTestDatabase(admin, name, owner ? [owner] : []);
          await admin.end();
          if (previous) await rm(previous, { recursive: true, force: true });
        }
      },
      30000,
    );
});
