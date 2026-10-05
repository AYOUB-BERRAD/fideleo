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
describe('FID-46 additive migration', () => {
  for (const upgrade of [null, 35, 36, 38])
    it(
      upgrade
        ? `upgrades 00${upgrade} without losing existing data and reruns`
        : 'installs 0001→latest and reruns',
      async () => {
        const admin = new Pool({ connectionString: url });
        const name = `fid46_${randomUUID().replaceAll('-', '')}`;
        const target = new URL(url);
        target.pathname = `/${name}`;
        let owner: Pool | undefined;
        let previous: string | undefined;
        let previousConsentXid = '0';
        let previousTimelineDefinition: string | undefined;
        try {
          await admin.query(`CREATE DATABASE ${name}`);
          owner = new Pool({ connectionString: target.toString() });
          const tenant = randomUUID(),
            customer = randomUUID(),
            membership = randomUUID(),
            consent = randomUUID();
          const directory = path.resolve('packages/database/migrations');
          if (upgrade) {
            previous = await mkdtemp(path.join(tmpdir(), 'fid46-pre-'));
            for (const file of (await readdir(directory)).filter(
              (file) => file.endsWith('.sql') && file < `00${upgrade + 1}_`,
            ))
              await copyFile(path.join(directory, file), path.join(previous, file));
            await runMigrations(owner, previous);
            await owner.query(
              `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Preserved',$2,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',now(),now())`,
              [tenant, name.replaceAll('_', '-')],
            );
            await owner.query(
              `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at)
              VALUES($1::uuid,'workos',$1::uuid::text,'migration@example.test',now(),'ACTIVE',now(),now())`,
              [customer],
            );
            await owner.query(
              `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at)
              VALUES($1,$2,$3,'ACTIVE',now(),now())`,
              [membership, tenant, customer],
            );
            await owner.query(
              `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,policy_text,collection_source,decision_sequence,recorded_at)
              VALUES($1,$2,$3,'EMAIL','DENIED','v1','Preserved','CUSTOMER_APP',1,now())`,
              [consent, tenant, membership],
            );
            if (upgrade >= 37) {
              previousConsentXid = (
                await owner.query(
                  'SELECT customer_360_xid::text AS xid FROM consent_decision WHERE id=$1',
                  [consent],
                )
              ).rows[0].xid;
              previousTimelineDefinition = (
                await owner.query(
                  "SELECT pg_get_functiondef('fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer)'::regprocedure) AS definition",
                )
              ).rows[0].definition;
            }
          }
          const result = await runMigrations(owner, directory);
          expect(result.applied.at(-1)).toBe('0042_fid_47_segment_definition_guards.sql');
          if (upgrade) expect(result.applied).toHaveLength(42 - upgrade);
          if (previousTimelineDefinition) {
            expect(
              (
                await owner.query(
                  "SELECT pg_get_functiondef('fideleo_customer_360_timeline(uuid,uuid,timestamptz,pg_snapshot,timestamptz,text,integer)'::regprocedure) AS definition",
                )
              ).rows[0].definition,
            ).toBe(previousTimelineDefinition);
          }
          expect(await runMigrations(owner, directory)).toEqual({ applied: [], pending: [] });
          expect(await runMigrations(owner, directory, false)).toEqual({
            applied: [],
            pending: [],
          });
          const tables = await owner.query(
            `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('customer_note','customer_note_audit')`,
          );
          expect(tables.rows).toHaveLength(2);
          expect(tables.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(
            true,
          );
          const rights = await owner.query(
            `SELECT has_table_privilege('fideleo_app','customer_note','INSERT') AS insert,has_table_privilege('fideleo_app','customer_note_audit','SELECT') AS audit,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='fideleo_app'`,
          );
          expect(rights.rows[0]).toEqual({
            insert: false,
            audit: false,
            rolsuper: false,
            rolbypassrls: false,
          });
          const markers =
            await owner.query(`SELECT table_name,is_nullable,data_type FROM information_schema.columns
            WHERE table_name IN ('ledger_entry','consent_decision','reward_grant') AND column_name='customer_360_xid' ORDER BY table_name`);
          expect(markers.rows).toHaveLength(3);
          expect(
            markers.rows.every((row) => row.is_nullable === 'NO' && row.data_type === 'xid8'),
          ).toBe(true);
          expect(
            (
              await owner.query(`SELECT count(*)::int AS count FROM pg_trigger WHERE tgname IN
            ('ledger_entry_customer_360_xid','consent_decision_customer_360_xid','reward_grant_customer_360_xid') AND tgenabled='O'`)
            ).rows[0].count,
          ).toBe(3);
          if (upgrade) {
            expect((await owner.query('SELECT name FROM tenant')).rows).toEqual([
              { name: 'Preserved' },
            ]);
            expect(
              (
                await owner.query(
                  'SELECT customer_360_xid::text AS xid,policy_text FROM consent_decision WHERE id=$1',
                  [consent],
                )
              ).rows,
            ).toEqual([{ xid: previousConsentXid, policy_text: 'Preserved' }]);
            const client = await owner.connect();
            try {
              await client.query('BEGIN');
              const xid = (await client.query('SELECT pg_current_xact_id()::text AS xid')).rows[0]
                .xid;
              await client.query('SAVEPOINT marker');
              const inserted = await client.query(
                `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,policy_text,collection_source,decision_sequence,recorded_at,customer_360_xid)
                VALUES($1,$2,$3,'EMAIL','DENIED','v1','New','CUSTOMER_APP',2,now(),'0')
                RETURNING xmin::text AS xmin,customer_360_xid::text AS xid`,
                [randomUUID(), tenant, membership],
              );
              expect(inserted.rows[0].xid).toBe(xid);
              expect(inserted.rows[0].xmin).not.toBe(xid);
            } finally {
              await client.query('ROLLBACK');
              client.release();
            }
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
