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
          expect(applied.applied).toHaveLength(upgrade ? 17 : 63);
          expect(applied.applied.at(-1)).toBe('0063_fid_103_loyalty_account_deadlock.sql');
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
                'email_delivery_suppression',
                'email_provider_delivery_identity',
              ],
            ],
          );
          expect(protections.rows).toHaveLength(6);
          expect(
            protections.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity),
          ).toBe(true);

          const privileges = await owner.query(
            `SELECT
              has_table_privilege('fideleo_app','email_delivery_attempt','SELECT') AS app_table,
              has_table_privilege('fideleo_worker','email_delivery_attempt','SELECT') AS worker_table,
              has_table_privilege('fideleo_worker','email_provider_delivery_identity','SELECT') AS worker_identity,
              has_function_privilege('public','fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)','EXECUTE') AS public_claim,
              has_function_privilege('fideleo_app','fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)','EXECUTE') AS app_claim,
              has_function_privilege('fideleo_worker','fideleo_claim_email_deliveries(uuid,timestamptz,integer,integer)','EXECUTE') AS worker_claim,
              has_function_privilege('public','fideleo_prepare_email_provider_identity(uuid,uuid,uuid,bigint,text,uuid,timestamptz)','EXECUTE') AS public_prepare,
              has_function_privilege('fideleo_worker','fideleo_prepare_email_provider_identity(uuid,uuid,uuid,bigint,text,uuid,timestamptz)','EXECUTE') AS worker_prepare`,
          );
          expect(privileges.rows[0]).toEqual({
            app_table: false,
            worker_table: false,
            worker_identity: false,
            public_claim: false,
            app_claim: false,
            worker_claim: true,
            public_prepare: false,
            worker_prepare: true,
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
      const providerAccount = randomUUID();

      const preIdentityCrashStamp = new Date(stamp.getTime() + 30_001);
      const preIdentityReclaim = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          preIdentityCrashStamp,
        ])
      ).rows.find((item) => item.id === accepted.id)!;
      expect(preIdentityReclaim.action).toBe('RECONCILE');
      await expect(
        worker.query('SELECT * FROM fideleo_get_email_provider_identity($1,$2,$3)', [
          accepted.provider_key,
          'RESEND',
          providerAccount,
        ]),
      ).resolves.toMatchObject({ rows: [] });
      await expect(
        worker.query(
          `SELECT fideleo_complete_email_reconciliation(
             $1,$2,$3,$4,'NOT_FOUND',NULL,NULL,NULL
           ) AS status`,
          [accepted.id, leaseOwner, preIdentityReclaim.fencing_token, preIdentityCrashStamp],
        ),
      ).resolves.toMatchObject({ rows: [{ status: 'QUEUED' }] });
      await expect(
        owner.query(
          `SELECT a.status,q.state FROM email_delivery_attempt a
           JOIN email_delivery_quota_reservation q ON q.attempt_id=a.id WHERE a.id=$1`,
          [accepted.id],
        ),
      ).resolves.toMatchObject({ rows: [{ status: 'QUEUED', state: 'RELEASED' }] });

      let providerStamp = new Date(preIdentityCrashStamp.getTime() + 5 * 60_000);
      const preIdentityRetry = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          providerStamp,
        ])
      ).rows.find((item) => item.id === accepted.id)!;
      expect(preIdentityRetry.action).toBe('ADMIT');
      await expect(
        worker.query('SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)', [
          accepted.id,
          leaseOwner,
          preIdentityRetry.fencing_token,
          providerStamp,
        ]),
      ).resolves.toMatchObject({ rows: [{ decision: 'READY' }] });
      await expect(
        owner.query(
          `SELECT a.status,q.state FROM email_delivery_attempt a
           JOIN email_delivery_quota_reservation q ON q.attempt_id=a.id WHERE a.id=$1`,
          [accepted.id],
        ),
      ).resolves.toMatchObject({ rows: [{ status: 'READY', state: 'RESERVED' }] });
      accepted.fencing_token = preIdentityRetry.fencing_token;

      const identities = await Promise.all(
        Array.from({ length: 12 }, () =>
          worker!.query(
            'SELECT * FROM fideleo_prepare_email_provider_identity($1,$2,$3,$4,$5,$6,$7)',
            [
              accepted.tenant_id,
              accepted.id,
              leaseOwner,
              accepted.fencing_token,
              'RESEND',
              providerAccount,
              providerStamp,
            ],
          ),
        ),
      );
      const externalIds = identities.map((result) => result.rows[0].external_id);
      expect(new Set(externalIds).size).toBe(1);
      expect(externalIds[0]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(externalIds[0]).not.toBe(accepted.provider_key);
      for (const [fingerprint, compatible] of [
        ['a'.repeat(64), true],
        ['a'.repeat(64), true],
        ['b'.repeat(64), false],
      ] as const)
        await expect(
          worker.query(
            'SELECT fideleo_bind_email_provider_payload($1,$2,$3,$4,$5,$6,$7,$8,$9) AS compatible',
            [
              accepted.tenant_id,
              accepted.id,
              leaseOwner,
              accepted.fencing_token,
              'RESEND',
              providerAccount,
              externalIds[0],
              fingerprint,
              providerStamp,
            ],
          ),
        ).resolves.toMatchObject({ rows: [{ compatible }] });
      await expect(
        worker.query('SELECT fideleo_bind_email_provider_payload($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
          accepted.tenant_id,
          accepted.id,
          randomUUID(),
          accepted.fencing_token,
          'RESEND',
          providerAccount,
          externalIds[0],
          'a'.repeat(64),
          providerStamp,
        ]),
      ).rejects.toMatchObject({ code: 'P5002' });
      await expect(
        worker.query(
          'SELECT * FROM fideleo_prepare_email_provider_identity($1,$2,$3,$4,$5,$6,$7)',
          [
            randomUUID(),
            accepted.id,
            leaseOwner,
            accepted.fencing_token,
            'RESEND',
            providerAccount,
            providerStamp,
          ],
        ),
      ).rejects.toMatchObject({ code: 'P5002' });

      const noReferenceCrashStamp = new Date(providerStamp.getTime() + 30_001);
      const noReferenceReclaim = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          noReferenceCrashStamp,
        ])
      ).rows.find((item) => item.id === accepted.id)!;
      expect(noReferenceReclaim.action).toBe('RECONCILE');
      await expect(
        worker.query('SELECT * FROM fideleo_get_email_provider_identity($1,$2,$3)', [
          accepted.provider_key,
          'RESEND',
          providerAccount,
        ]),
      ).resolves.toMatchObject({
        rows: [{ external_id: externalIds[0], provider_reference: null }],
      });
      await expect(
        worker.query(
          `SELECT fideleo_complete_email_reconciliation(
             $1,$2,$3,$4,'UNKNOWN',NULL,NULL,'RESEND_REFERENCE_UNKNOWN'
           ) AS status`,
          [accepted.id, leaseOwner, noReferenceReclaim.fencing_token, noReferenceCrashStamp],
        ),
      ).resolves.toMatchObject({ rows: [{ status: 'UNKNOWN' }] });
      await expect(
        owner.query(
          `SELECT a.status,a.outcome_code,q.state FROM email_delivery_attempt a
           JOIN email_delivery_quota_reservation q ON q.attempt_id=a.id WHERE a.id=$1`,
          [accepted.id],
        ),
      ).resolves.toMatchObject({
        rows: [{ status: 'UNKNOWN', outcome_code: 'RESEND_REFERENCE_UNKNOWN', state: 'RESERVED' }],
      });

      providerStamp = new Date(noReferenceCrashStamp.getTime() + 1);
      accepted.fencing_token = (
        await owner.query<{ fencing_token: string }>(
          `UPDATE email_delivery_attempt SET status='READY',available_at=$4,lease_owner=$2,
             lease_expires_at=$3,fencing_token=fencing_token+1,updated_at=$4
           WHERE id=$1 RETURNING fencing_token`,
          [accepted.id, leaseOwner, new Date(providerStamp.getTime() + 30_000), providerStamp],
        )
      ).rows[0]!.fencing_token;

      await expect(
        worker.query(
          'SELECT fideleo_record_email_provider_reference($1,$2,$3,$4,$5,$6,$7,$8,$9) AS recorded',
          [
            accepted.tenant_id,
            accepted.id,
            leaseOwner,
            accepted.fencing_token,
            'RESEND',
            providerAccount,
            externalIds[0],
            'resend-email-id',
            providerStamp,
          ],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: true }] });

      const knownReferenceCrashStamp = new Date(providerStamp.getTime() + 30_001);
      const knownReferenceReclaim = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          knownReferenceCrashStamp,
        ])
      ).rows.find((item) => item.id === accepted.id)!;
      expect(knownReferenceReclaim.action).toBe('RECONCILE');
      await expect(
        worker.query('SELECT * FROM fideleo_get_email_provider_identity($1,$2,$3)', [
          accepted.provider_key,
          'RESEND',
          providerAccount,
        ]),
      ).resolves.toMatchObject({
        rows: [{ external_id: externalIds[0], provider_reference: 'resend-email-id' }],
      });
      await expect(
        worker.query(
          `SELECT fideleo_complete_email_reconciliation(
             $1,$2,$3,$4,'UNKNOWN',NULL,NULL,'RESEND_LOOKUP_NOT_FOUND'
           ) AS status`,
          [accepted.id, leaseOwner, knownReferenceReclaim.fencing_token, knownReferenceCrashStamp],
        ),
      ).resolves.toMatchObject({ rows: [{ status: 'UNKNOWN' }] });
      await expect(
        owner.query(
          `SELECT a.status,a.outcome_code,q.state FROM email_delivery_attempt a
           JOIN email_delivery_quota_reservation q ON q.attempt_id=a.id WHERE a.id=$1`,
          [accepted.id],
        ),
      ).resolves.toMatchObject({
        rows: [{ status: 'UNKNOWN', outcome_code: 'RESEND_LOOKUP_NOT_FOUND', state: 'RESERVED' }],
      });

      const competingCampaign = await addPreparedCampaign();
      const competingStamp = new Date(knownReferenceCrashStamp.getTime() + 1);
      const competingClaim = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          competingStamp,
        ])
      ).rows.find((item) => item.campaign_id === competingCampaign)!;
      await expect(
        worker.query('SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)', [
          competingClaim.id,
          leaseOwner,
          competingClaim.fencing_token,
          competingStamp,
        ]),
      ).resolves.toMatchObject({ rows: [{ decision: 'BLOCKED' }] });

      providerStamp = new Date(knownReferenceCrashStamp.getTime() + 2);
      accepted.fencing_token = (
        await owner.query<{ fencing_token: string }>(
          `UPDATE email_delivery_attempt SET status='READY',available_at=$4,lease_owner=$2,
             lease_expires_at=$3,fencing_token=fencing_token+1,updated_at=$4
           WHERE id=$1 RETURNING fencing_token`,
          [accepted.id, leaseOwner, new Date(providerStamp.getTime() + 30_000), providerStamp],
        )
      ).rows[0]!.fencing_token;
      await worker.query(
        `SELECT fideleo_complete_email_send($1,$2,$3,$4,'OBSERVED','ACCEPTED','resend-email-id',NULL,false)`,
        [accepted.id, leaseOwner, accepted.fencing_token, providerStamp],
      );
      expect(
        (
          await owner.query(
            "SELECT count(*)::int AS count FROM email_delivery_quota_reservation WHERE state='COMMITTED'",
          )
        ).rows[0].count,
      ).toBe(1);

      const reconcileStamp = new Date(providerStamp.getTime() + 100);
      const reconcileFence = (
        await owner.query<{ fencing_token: string }>(
          `UPDATE email_delivery_attempt SET status='UNKNOWN',lease_owner=$2,
             lease_expires_at=$3,fencing_token=fencing_token+1,updated_at=$4
           WHERE id=$1 RETURNING fencing_token`,
          [accepted.id, leaseOwner, new Date(reconcileStamp.getTime() + 30_000), reconcileStamp],
        )
      ).rows[0]!.fencing_token;
      await expect(
        worker.query(
          `SELECT fideleo_complete_email_reconciliation(
             $1,$2,$3,$4,'OBSERVED','BOUNCED','resend-email-id',NULL
           ) AS status`,
          [accepted.id, leaseOwner, reconcileFence, reconcileStamp],
        ),
      ).resolves.toMatchObject({ rows: [{ status: 'BOUNCED' }] });
      await expect(
        owner.query(
          `SELECT reason,source,provider_event_id FROM email_delivery_suppression
           WHERE tenant_id=$1 AND membership_id=$2`,
          [tenant, membership],
        ),
      ).resolves.toMatchObject({
        rows: [{ reason: 'BOUNCE', source: 'RECONCILE', provider_event_id: null }],
      });
      await owner.query(
        `DELETE FROM email_delivery_suppression WHERE tenant_id=$1 AND membership_id=$2`,
        [tenant, membership],
      );
      await owner.query(
        `UPDATE email_delivery_attempt SET status='ACCEPTED',lease_owner=NULL,
           lease_expires_at=NULL,updated_at=$2 WHERE id=$1`,
        [accepted.id, new Date(reconcileStamp.getTime() + 1)],
      );

      await addPreparedCampaign();
      const withdrawn = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          new Date(reconcileStamp.getTime() + 1_000),
        ])
      ).rows.find((item) => item.action === 'ADMIT')!;
      const blocker = await owner.connect();
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM membership WHERE id=$1 FOR UPDATE', [membership]);
      const pendingAdmission = worker.query(
        'SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)',
        [
          withdrawn.id,
          leaseOwner,
          withdrawn.fencing_token,
          new Date(reconcileStamp.getTime() + 1_000),
        ],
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
          `SELECT fideleo_record_email_callback($1,$2,'event-1','DELIVERED','resend-email-id',$3) AS recorded`,
          [tenant, accepted.provider_key, stamp],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: true }] });
      await expect(
        worker.query(
          `SELECT fideleo_record_email_callback($1,$2,'event-1','DELIVERED','resend-email-id',$3) AS recorded`,
          [tenant, accepted.provider_key, stamp],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: false }] });
      await expect(
        worker.query(
          `SELECT fideleo_record_email_callback($1,$2,'event-2','ACCEPTED','resend-email-id',$3) AS recorded`,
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

      await expect(
        worker.query(
          `SELECT fideleo_record_resend_email_callback($1,'resend-email-id','resend-event-1','ACCEPTED',$2) AS recorded`,
          [providerAccount, new Date('2026-03-30T12:01:00.000Z')],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: true }] });
      expect(
        (await owner.query('SELECT status FROM email_delivery_attempt WHERE id=$1', [accepted.id]))
          .rows[0].status,
      ).toBe('DELIVERED');
      await expect(
        worker.query(
          `SELECT fideleo_record_resend_email_callback($1,'resend-email-id','resend-event-2','COMPLAINED',$2) AS recorded`,
          [providerAccount, new Date('2026-03-30T12:02:00.000Z')],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: true }] });
      await expect(
        worker.query(
          `SELECT fideleo_record_resend_email_callback($1,'resend-email-id','resend-event-2','COMPLAINED',$2) AS recorded`,
          [providerAccount, new Date('2026-03-30T12:02:01.000Z')],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: false }] });
      await expect(
        worker.query(
          `SELECT fideleo_record_resend_email_callback($1,'resend-email-id','spoofed','DELIVERED',$2) AS recorded`,
          [randomUUID(), new Date('2026-03-30T12:03:00.000Z')],
        ),
      ).resolves.toMatchObject({ rows: [{ recorded: false }] });
      expect(
        (await owner.query('SELECT status FROM email_delivery_attempt WHERE id=$1', [accepted.id]))
          .rows[0].status,
      ).toBe('COMPLAINED');
      expect(
        (
          await owner.query(
            'SELECT reason FROM email_delivery_suppression WHERE tenant_id=$1 AND membership_id=$2',
            [tenant, membership],
          )
        ).rows[0].reason,
      ).toBe('COMPLAINT');

      const suppressedCampaign = await addPreparedCampaign();
      const suppressedClaim = (
        await worker.query('SELECT * FROM fideleo_claim_email_deliveries($1,$2,30000,10)', [
          leaseOwner,
          new Date('2026-03-30T12:04:00.000Z'),
        ])
      ).rows.find((item) => item.campaign_id === suppressedCampaign)!;
      await expect(
        worker.query('SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)', [
          suppressedClaim.id,
          leaseOwner,
          suppressedClaim.fencing_token,
          new Date('2026-03-30T12:04:00.000Z'),
        ]),
      ).resolves.toMatchObject({ rows: [{ decision: 'BLOCKED' }] });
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
