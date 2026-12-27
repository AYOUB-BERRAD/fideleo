import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { describe, it, expect } from 'vitest';
import { runMigrations } from './migrations';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';
import { withTenantTransaction } from './tenant-context';
const url =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
describe('FID-48 additive migration', () => {
  for (const upgrade of [false, true])
    it(
      upgrade
        ? 'upgrades0042 preserving private note revisions and adds only metadata audit'
        : 'installs fresh and reruns without pending',
      async () => {
        const admin = new Pool({ connectionString: url }),
          name = 'fid48_' + randomUUID().replaceAll('-', ''),
          target = new URL(url);
        target.pathname = '/' + name;
        let owner: Pool | undefined, previous: string | undefined;
        const tenant = randomUUID(),
          customer = randomUUID(),
          member = randomUUID(),
          user = randomUUID(),
          staff = randomUUID(),
          note = randomUUID();
        try {
          await admin.query(`CREATE DATABASE ${name}`);
          owner = new Pool({ connectionString: target.toString() });
          const directory = path.resolve('packages/database/migrations');
          if (upgrade) {
            previous = await mkdtemp(path.join(tmpdir(), 'fid48-upgrade-'));
            for (const file of (await readdir(directory)).filter(
              (file) => file.endsWith('.sql') && file < '0043_',
            ))
              await copyFile(path.join(directory, file), path.join(previous, file));
            await runMigrations(owner, previous);
            await owner.query(
              `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Preserved',$1::uuid::text,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',now(),now())`,
              [tenant],
            );
            await owner.query(
              `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,'fixture@example.test',now(),'ACTIVE',now(),now())`,
              [customer],
            );
            await owner.query(
              `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',now(),now())`,
              [member, tenant, customer],
            );
            await owner.query(
              `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,'Owner','ACTIVE',now(),now())`,
              [user],
            );
            await owner.query(
              `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at) VALUES($1,$2,$3,'OWNER','ACTIVE',true,now(),now())`,
              [staff, tenant, user],
            );
            await withTenantTransaction(owner, tenant, (c) =>
              c.query('SELECT * FROM fideleo_write_customer_note($1,$2,$3,$4,$5,0,$6)', [
                tenant,
                member,
                note,
                staff,
                'Original private text',
                randomUUID(),
              ]),
            );
          }
          const applied = await runMigrations(owner, directory);
          expect(applied.applied).toHaveLength(upgrade ? 21 : 63);
          expect(applied.applied.at(-1)).toBe('0063_fid_103_loyalty_account_deadlock.sql');
          expect(await runMigrations(owner, directory)).toEqual({ applied: [], pending: [] });
          expect(await runMigrations(owner, directory, false)).toEqual({
            applied: [],
            pending: [],
          });
          expect(
            (
              await owner.query(
                "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('crm_export_job','crm_access_audit')",
              )
            ).rows,
          ).toEqual([
            { relrowsecurity: true, relforcerowsecurity: true },
            { relrowsecurity: true, relforcerowsecurity: true },
          ]);
          expect(
            (
              await owner.query(
                "SELECT has_table_privilege('fideleo_app','crm_access_audit','SELECT') AS audit,has_table_privilege('fideleo_app','crm_export_job','UPDATE') AS update,has_table_privilege('fideleo_worker','crm_export_job','SELECT') AS worker,has_function_privilege('fideleo_app','fideleo_claim_crm_exports(integer)','EXECUTE') AS claim",
              )
            ).rows[0],
          ).toEqual({ audit: false, update: false, worker: false, claim: false });
          if (upgrade) {
            expect(
              (await owner.query('SELECT body FROM customer_note_audit WHERE note_id=$1', [note]))
                .rows,
            ).toEqual([{ body: 'Original private text' }]);
            expect(
              (await owner.query('SELECT count(*)::integer AS count FROM crm_access_audit')).rows[0]
                .count,
            ).toBe(0);
            await withTenantTransaction(owner, tenant, (c) =>
              c.query('SELECT * FROM fideleo_write_customer_note($1,$2,$3,$4,$5,1,$6)', [
                tenant,
                member,
                note,
                staff,
                'Updated private text',
                randomUUID(),
              ]),
            );
            expect(
              (await owner.query('SELECT kind,membership_id FROM crm_access_audit')).rows,
            ).toEqual([{ kind: 'NOTE_UPDATED', membership_id: member }]);
            expect(
              (
                await owner.query(
                  'SELECT body FROM customer_note_audit WHERE note_id=$1 ORDER BY revision',
                  [note],
                )
              ).rows,
            ).toEqual([{ body: 'Original private text' }, { body: 'Updated private text' }]);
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
