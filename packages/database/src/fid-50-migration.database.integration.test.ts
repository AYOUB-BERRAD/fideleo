import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from './migrations';
import { closePoolsAndDropTestDatabase } from './migration-test-teardown';

const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';

const targetUrl = (source: string, database: string) => {
  const target = new URL(source);
  target.pathname = `/${database}`;
  return target.toString();
};

describe('FID-50 additive communications delivery migration', () => {
  for (const upgrade of [false, true]) {
    it(
      upgrade
        ? 'upgrades 0046 without changing historical checksums'
        : 'installs fresh, forces RLS and reruns cleanly',
      async () => {
        const admin = new Pool({ connectionString: migrationUrl });
        const database = `fid50_${randomUUID().replaceAll('-', '')}`;
        let owner: Pool | undefined;
        let previousDirectory: string | undefined;
        let history: unknown[] = [];
        try {
          await admin.query(`CREATE DATABASE ${database}`);
          owner = new Pool({ connectionString: targetUrl(migrationUrl, database) });
          if (upgrade) {
            previousDirectory = await mkdtemp(path.join(tmpdir(), 'fid50-upgrade-'));
            const directory = path.resolve('packages/database/migrations');
            for (const filename of (await readdir(directory)).filter(
              (value) => value.endsWith('.sql') && value < '0047_',
            ))
              await copyFile(
                path.join(directory, filename),
                path.join(previousDirectory, filename),
              );
            await runMigrations(owner, previousDirectory);
            history = (
              await owner.query(
                'SELECT version,checksum FROM fideleo_schema_migrations ORDER BY version',
              )
            ).rows;
          }

          const applied = await runMigrations(owner, path.resolve('packages/database/migrations'));
          expect(applied.applied).toHaveLength(upgrade ? 1 : 47);
          expect(applied.applied.at(-1)).toBe('0047_fid_50_communications_delivery.sql');
          await expect(
            runMigrations(owner, path.resolve('packages/database/migrations')),
          ).resolves.toEqual({ applied: [], pending: [] });
          if (upgrade)
            expect(
              (
                await owner.query(
                  "SELECT version,checksum FROM fideleo_schema_migrations WHERE version<'0047' ORDER BY version",
                )
              ).rows,
            ).toEqual(history);

          const protections = await owner.query<{
            relname: string;
            relrowsecurity: boolean;
            relforcerowsecurity: boolean;
          }>(
            `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
             WHERE relname=ANY($1::text[]) ORDER BY relname`,
            [
              [
                'email_delivery_attempt',
                'email_delivery_observation',
                'email_delivery_policy',
                'email_delivery_quota_reservation',
              ],
            ],
          );
          expect(protections.rows).toHaveLength(4);
          expect(
            protections.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity),
          ).toBe(true);

          const privileges = await owner.query(
            `SELECT
              has_table_privilege('fideleo_app','email_delivery_attempt','SELECT') AS app_table,
              has_table_privilege('fideleo_worker','email_delivery_attempt','SELECT') AS worker_table,
              has_function_privilege('public','fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)','EXECUTE') AS public_claim,
              has_function_privilege('fideleo_app','fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)','EXECUTE') AS app_claim,
              has_function_privilege('fideleo_worker','fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)','EXECUTE') AS worker_claim`,
          );
          expect(privileges.rows[0]).toEqual({
            app_table: false,
            worker_table: false,
            public_claim: false,
            app_claim: false,
            worker_claim: true,
          });

          const definers = await owner.query<{ proname: string; secure_path: boolean }>(
            `SELECT p.proname,p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog'] AS secure_path
             FROM pg_proc p WHERE p.proname LIKE 'fideleo_%email_%' ORDER BY p.proname`,
          );
          expect(definers.rows.length).toBeGreaterThanOrEqual(5);
          expect(definers.rows.every((row) => row.secure_path)).toBe(true);
        } finally {
          await closePoolsAndDropTestDatabase(admin, database, owner ? [owner] : []);
          await admin.end();
          if (previousDirectory) await rm(previousDirectory, { recursive: true, force: true });
        }
      },
      40_000,
    );
  }
});

describe('FID-50 delivery admission with real PostgreSQL', () => {
  it('serializes cross-campaign quota, rechecks consent, defers IANA quiet hours and deduplicates callbacks', async () => {
    const admin = new Pool({ connectionString: migrationUrl });
    const database = `fid50_admission_${randomUUID().replaceAll('-', '')}`;
    let owner: Pool | undefined;
    let worker: Pool | undefined;
    try {
      await admin.query(`CREATE DATABASE ${database}`);
      owner = new Pool({ connectionString: targetUrl(migrationUrl, database) });
      worker = new Pool({ connectionString: targetUrl(workerUrl, database) });
      await runMigrations(owner, path.resolve('packages/database/migrations'));
      const tenant = randomUUID();
      const store = randomUUID();
      const staffUser = randomUUID();
      const staff = randomUUID();
      const customer = randomUUID();
      const membership = randomUUID();
      const segment = randomUUID();
      const definition = { version: 1, storeIds: null, rules: [] };
      const scope = { role: 'OWNER', allStores: true, storeIds: [store] };
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at)
         VALUES($1,'Delivery tenant',$1::uuid::text,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',now(),now())`,
        [tenant],
      );
      await owner.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at)
         VALUES($1,$2,'Store','main','Europe/Paris','ACTIVE',
         '{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',1,now(),now())`,
        [store, tenant],
      );
      await owner.query(
        `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at)
         VALUES($1,'workos',$1::uuid::text,'Owner','ACTIVE',now(),now())`,
        [staffUser],
      );
      await owner.query(
        `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at)
         VALUES($1,$2,$3,'OWNER','ACTIVE',true,now(),now())`,
        [staff, tenant, staffUser],
      );
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at)
         VALUES($1,'workos',$1::uuid::text,'never-exported@example.test',now(),'ACTIVE',now(),now())`,
        [customer],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at)
         VALUES($1,$2,$3,'ACTIVE',now(),now())`,
        [membership, tenant, customer],
      );
      await owner.query(
        `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,
          policy_text,collection_source,decision_sequence,recorded_at)
         VALUES($1,$2,$3,'EMAIL','GRANTED','v1','Fixture','CUSTOMER_APP',1,now())`,
        [randomUUID(), tenant, membership],
      );
      await owner.query(
        `INSERT INTO segment(id,tenant_id,name,version,definition,created_by,updated_by,created_at,updated_at)
         VALUES($1,$2,'Delivery segment',1,$3,$4,$4,now(),now())`,
        [segment, tenant, definition, staff],
      );
      await owner.query(
        `INSERT INTO segment_revision(tenant_id,segment_id,version,name,definition,staff_membership_id,recorded_at)
         VALUES($1,$2,1,'Delivery segment',$3,$4,now())`,
        [tenant, segment, definition, staff],
      );
      await owner.query(
        `INSERT INTO email_delivery_policy(tenant_id,enabled,provider_mode,timezone,daily_cap,rolling_cap)
         VALUES($1,true,'SIMULATOR','UTC',1,3)`,
        [tenant],
      );

      const addPreparedCampaign = async () => {
        const campaign = randomUUID();
        await owner!.query(
          `INSERT INTO campaign(id,tenant_id,created_by,name,revision,version,status,segment_id,segment_version,
            definition,content,scheduled_at,approved_by,approval_scope,approved_at,scheduled_by,scheduling_scope,
            audience_as_of,audience_count,prepared_at,created_at,updated_at)
           VALUES($1,$2,$3,'Delivery',4,1,'PREPARED',$4,1,$5,
            '{"subject":"Hello","body":"Plain text"}',now(),$3,$6,now(),$3,$6,now(),1,now(),now(),now())`,
          [campaign, tenant, staff, segment, definition, scope],
        );
        await owner!.query(
          `INSERT INTO campaign_version(tenant_id,campaign_id,version,name,content,definition,segment_id,
            segment_version,scheduled_at,created_by,created_at)
           VALUES($1,$2,1,'Delivery','{"subject":"Hello","body":"Plain text"}',$3,$4,1,now(),$5,now())`,
          [tenant, campaign, definition, segment, staff],
        );
        await owner!.query(
          `INSERT INTO campaign_recipient(tenant_id,campaign_id,version,membership_id,selected_at,status)
           VALUES($1,$2,1,$3,now(),'PREPARED')`,
          [tenant, campaign, membership],
        );
        return campaign;
      };

      await Promise.all([addPreparedCampaign(), addPreparedCampaign()]);
      const stamp = new Date('2026-03-28T12:00:00.000Z');
      const leaseOwner = randomUUID();
      const claimed = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          stamp,
        ])
      ).rows;
      expect(claimed).toHaveLength(2);
      const admissions = await Promise.all(
        claimed.map((item) =>
          worker!.query('SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)', [
            item.id,
            leaseOwner,
            item.fencing_token,
            stamp,
          ]),
        ),
      );
      expect(admissions.map((result) => result.rows[0].decision).sort()).toEqual([
        'BLOCKED',
        'READY',
      ]);
      const accepted = claimed.find((_, index) => admissions[index]!.rows[0].decision === 'READY')!;
      await worker.query(
        `SELECT fideleo_complete_email_send($1,$2,$3,$4,'OBSERVED','ACCEPTED','sim:accepted',NULL,false)`,
        [accepted.id, leaseOwner, accepted.fencing_token, stamp],
      );
      expect(
        (
          await owner.query(
            "SELECT count(*)::int AS count FROM email_delivery_quota_reservation WHERE state='COMMITTED'",
          )
        ).rows[0].count,
      ).toBe(1);

      await addPreparedCampaign();
      const withdrawn = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          new Date(stamp.getTime() + 1_000),
        ])
      ).rows.find((item) => item.action === 'ADMIT')!;
      const blocker = await owner.connect();
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM membership WHERE id=$1 FOR UPDATE', [membership]);
      const pendingAdmission = worker.query(
        'SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)',
        [withdrawn.id, leaseOwner, withdrawn.fencing_token, new Date(stamp.getTime() + 1_000)],
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      await blocker.query(
        `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,
          policy_text,collection_source,decision_sequence,recorded_at)
         VALUES($1,$2,$3,'EMAIL','DENIED','v1','Fixture','CUSTOMER_APP',2,now())`,
        [randomUUID(), tenant, membership],
      );
      await blocker.query('COMMIT');
      blocker.release();
      await expect(pendingAdmission).resolves.toMatchObject({ rows: [{ decision: 'BLOCKED' }] });

      await owner.query(
        `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,
          policy_text,collection_source,decision_sequence,recorded_at)
         VALUES($1,$2,$3,'EMAIL','GRANTED','v1','Fixture','CUSTOMER_APP',3,now())`,
        [randomUUID(), tenant, membership],
      );
      await owner.query(
        `UPDATE email_delivery_policy SET timezone='Europe/Paris',daily_cap=10,rolling_cap=10,
          quiet_start='21:00',quiet_end='09:00' WHERE tenant_id=$1`,
        [tenant],
      );
      await addPreparedCampaign();
      const quietStamp = new Date('2026-03-29T00:30:00.000Z');
      const quiet = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          quietStamp,
        ])
      ).rows.find((item) => item.action === 'ADMIT')!;
      const deferred = await worker.query(
        'SELECT * FROM fideleo_admit_email_delivery($1,$2,$3,$4)',
        [quiet.id, leaseOwner, quiet.fencing_token, quietStamp],
      );
      expect(deferred.rows[0]).toEqual({
        decision: 'DEFERRED',
        next_at: new Date('2026-03-29T07:00:00.000Z'),
      });

      await owner.query('UPDATE email_delivery_policy SET enabled=false WHERE tenant_id=$1', [
        tenant,
      ]);
      await addPreparedCampaign();
      await expect(
        worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          new Date('2026-03-29T00:31:00.000Z'),
        ]),
      ).resolves.toMatchObject({ rows: [] });
      await owner.query(
        `UPDATE email_delivery_policy SET enabled=true,timezone='Invalid/Zone',quiet_start=NULL,quiet_end=NULL
         WHERE tenant_id=$1`,
        [tenant],
      );
      const invalidZone = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          new Date('2026-03-29T00:32:00.000Z'),
        ])
      ).rows.find((item) => item.action === 'ADMIT')!;
      await expect(
        worker.query('SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)', [
          invalidZone.id,
          leaseOwner,
          invalidZone.fencing_token,
          new Date('2026-03-29T00:32:00.000Z'),
        ]),
      ).resolves.toMatchObject({ rows: [{ decision: 'BLOCKED' }] });

      await expect(
        worker.query(
          `SELECT fideleo_record_email_callback($1,$2,'event-1','DELIVERED','sim:accepted',$3) AS recorded`,
          [tenant, accepted.provider_key, stamp],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: true }] });
      await expect(
        worker.query(
          `SELECT fideleo_record_email_callback($1,$2,'event-1','DELIVERED','sim:accepted',$3) AS recorded`,
          [tenant, accepted.provider_key, stamp],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: false }] });
      await expect(
        worker.query(
          `SELECT fideleo_record_email_callback($1,$2,'event-2','ACCEPTED','sim:accepted',$3) AS recorded`,
          [tenant, accepted.provider_key, stamp],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: true }] });
      expect(
        (await owner.query('SELECT status FROM email_delivery_attempt WHERE id=$1', [accepted.id]))
          .rows[0].status,
      ).toBe('DELIVERED');

      await owner.query(
        `UPDATE email_delivery_policy SET enabled=true,timezone='UTC',quiet_start=NULL,quiet_end=NULL
         WHERE tenant_id=$1`,
        [tenant],
      );
      const pagedCampaigns = await Promise.all([
        addPreparedCampaign(),
        addPreparedCampaign(),
        addPreparedCampaign(),
      ]);
      await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,2)', [
        randomUUID(),
        new Date('2026-03-30T12:00:00.000Z'),
      ]);
      expect(
        (
          await owner.query(
            'SELECT count(*)::int AS count FROM email_delivery_attempt WHERE campaign_id=ANY($1::uuid[])',
            [pagedCampaigns],
          )
        ).rows[0].count,
      ).toBe(2);
      await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,2)', [
        randomUUID(),
        new Date('2026-03-30T12:00:01.000Z'),
      ]);
      expect(
        (
          await owner.query(
            'SELECT count(*)::int AS count FROM email_delivery_attempt WHERE campaign_id=ANY($1::uuid[])',
            [pagedCampaigns],
          )
        ).rows[0].count,
      ).toBe(3);
    } finally {
      await closePoolsAndDropTestDatabase(
        admin,
        database,
        [worker, owner].filter((pool): pool is Pool => pool !== undefined),
      );
      await admin.end();
    }
  }, 40_000);
});
