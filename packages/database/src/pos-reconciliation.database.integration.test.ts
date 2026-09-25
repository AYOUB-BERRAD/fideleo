import { createHash, randomUUID } from 'node:crypto';
import { parseUpsertPosMemberMappingRequest } from '@fideleo/contracts';
import { createLedgerEntry } from '@fideleo/domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresPosManagementRepository } from './pos-management';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { PostgresLoyaltyLedgerRepository } from './loyalty-ledger';
import {
  posBusinessSource,
  PostgresPosInboxProcessor,
  PostgresPosInboxRepository,
} from './pos-reconciliation';
import { withTenantTransaction } from './tenant-context';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid57-${randomUUID().slice(0, 8)}`;
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);

describe('FID-57 POS mapping and reconciliation', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl, max: 20 });
  const workerPool = new Pool({ connectionString: workerUrl, max: 20 });
  const ownerPool = new Pool({ connectionString: ownerUrl });
  const tenant = randomUUID(),
    otherTenant = randomUUID(),
    store = randomUUID(),
    alternateStoreA = randomUUID(),
    alternateStoreB = randomUUID(),
    correctiveStore = randomUUID(),
    otherStore = randomUUID();
  const customer = randomUUID(),
    membership = randomUUID(),
    returnCustomer = randomUUID(),
    returnMembership = randomUUID(),
    debtCustomer = randomUUID(),
    debtMembership = randomUUID(),
    correctiveCustomer = randomUUID(),
    correctiveMembership = randomUUID(),
    otherCustomer = randomUUID(),
    otherMembership = randomUUID();
  const program = randomUUID(),
    version = randomUUID(),
    connection = randomUUID();
  const now = () => new Date();
  const management = new PostgresPosManagementRepository(runtimePool, now);
  const processor = new PostgresPosInboxProcessor(
    new PostgresPosInboxRepository(workerPool, runtimePool),
    runtimePool,
    { leaseOwner: `test-${randomUUID()}`, leaseMs: 5_000, retryMs: 100, batchSize: 20, now },
  );

  async function inbox(event: Record<string, unknown>, receivedAt = new Date()) {
    const id = randomUUID();
    const raw = JSON.stringify(event);
    await ownerPool.query(
      `INSERT INTO pos_inbox(id,tenant_id,connection_id,external_event_id,event_type,payload_hash,event_payload,received_at,status,available_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'RECEIVED',$8)`,
      [
        id,
        tenant,
        connection,
        event.eventId,
        event.type,
        createHash('sha256').update(raw).digest('hex'),
        event,
        receivedAt,
      ],
    );
    return id;
  }
  const base = (
    eventId: string,
    type: string,
    payload: Record<string, unknown>,
    storeRef = 'external-store',
  ) => ({
    schemaVersion: 1,
    eventId,
    type,
    externalStoreRef: storeRef,
    occurredAt: '2026-09-25T01:00:00.000Z',
    payload,
  });
  async function mapDefaults() {
    await management.upsertStore({
      tenantId: tenant,
      connectionId: connection,
      externalStoreRef: 'external-store',
      storeId: store,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: 'external-member',
      membershipId: returnMembership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
  }

  beforeAll(async () => {
    const created = new Date('2026-09-25T00:00:00.000Z');
    for (const [id, suffix] of [
      [tenant, 'a'],
      [otherTenant, 'b'],
    ])
      await ownerPool.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE','fr-FR',$4,$5,$5)`,
        [id, `${prefix}-${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, created],
      );
    for (const [id, tenantId, code] of [
      [store, tenant, 'store-a'],
      [alternateStoreA, tenant, 'store-a2'],
      [alternateStoreB, tenant, 'store-a3'],
      [correctiveStore, tenant, 'store-corrective'],
      [otherStore, otherTenant, 'store-b'],
    ])
      await ownerPool.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,$3,$4,'UTC','ACTIVE',$5,1,$6,$6)`,
        [id, tenantId, code, `${prefix}-${code}`, hours, created],
      );
    for (const [id, subject, email] of [
      [customer, 'a', `${prefix}-a@example.test`],
      [returnCustomer, 'return', `${prefix}-return@example.test`],
      [debtCustomer, 'debt', `${prefix}-debt@example.test`],
      [correctiveCustomer, 'corrective', `${prefix}-corrective@example.test`],
      [otherCustomer, 'b', `${prefix}-b@example.test`],
    ])
      await ownerPool.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$2,$3,$4,'ACTIVE',$4,$4)`,
        [id, `${prefix}-${subject}`, email, created],
      );
    await ownerPool.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4),($5,$2,$6,'ACTIVE',$4,$4),($7,$8,$9,'ACTIVE',$4,$4)`,
      [
        membership,
        tenant,
        customer,
        created,
        returnMembership,
        returnCustomer,
        otherMembership,
        otherTenant,
        otherCustomer,
      ],
    );
    await ownerPool.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at)
       VALUES($1,$2,$3,'ACTIVE',$4,$4),($5,$2,$6,'ACTIVE',$4,$4)`,
      [debtMembership, tenant, debtCustomer, created, correctiveMembership, correctiveCustomer],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'Points','ACTIVE',$3,$3)`,
      [program, tenant, created],
    );
    await ownerPool.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,expires_after_days,created_at,updated_at,published_at,retired_at) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,NULL,$4,$4,NULL,NULL)`,
      [version, tenant, program, created],
    );
    await ownerPool.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY',$4,$5,$5)`,
      [randomUUID(), tenant, version, { type: 'FIXED_POINTS', units: 10 }, created],
    );
    await withTenantTransaction(runtimePool, tenant, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenant,
        program,
        version,
        created,
      ]),
    );
    await ownerPool.query(
      `INSERT INTO pos_connection(id,tenant_id,provider_key,name,primary_secret_ref,status,created_at,updated_at) VALUES($1,$2,'CONTRACT_SIMULATOR','Simulator','POS_WEBHOOK_SECRET_TEST','ACTIVE',$3,$3)`,
      [connection, tenant, created],
    );
  });
  afterAll(async () => {
    await Promise.all([runtimePool.end(), workerPool.end(), ownerPool.end()]);
  });

  it('rejects email linkage and cross-tenant mapping targets', async () => {
    expect(() =>
      parseUpsertPosMemberMappingRequest({
        tenantId: tenant,
        connectionId: connection,
        email: 'customer@example.test',
      }),
    ).toThrow();
    await expect(
      management.upsertStore({
        tenantId: tenant,
        connectionId: connection,
        externalStoreRef: 'cross-store',
        storeId: otherStore,
        expectedVersion: null,
        actorRef: 'staff-membership:test',
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'POS_MAPPING_NOT_FOUND' });
    await expect(
      management.upsertMember({
        tenantId: tenant,
        connectionId: connection,
        externalMemberRef: 'cross-member',
        membershipId: otherMembership,
        expectedVersion: null,
        actorRef: 'staff-membership:test',
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'POS_MAPPING_NOT_FOUND' });
  });

  it('replays identical mappings and serializes explicit remaps by version', async () => {
    const externalStoreRef = `${prefix}-remap-store`;
    const created = await management.upsertStore({
      tenantId: tenant,
      connectionId: connection,
      externalStoreRef,
      storeId: store,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    await expect(
      management.upsertStore({
        tenantId: tenant,
        connectionId: connection,
        externalStoreRef,
        storeId: store,
        expectedVersion: null,
        actorRef: 'staff-membership:test',
        requestId: randomUUID(),
      }),
    ).resolves.toEqual({ ...created, outcome: 'REPLAY' });

    const attempts = await Promise.allSettled(
      [alternateStoreA, alternateStoreB].map((storeId) =>
        management.upsertStore({
          tenantId: tenant,
          connectionId: connection,
          externalStoreRef,
          storeId,
          expectedVersion: 1n,
          actorRef: 'staff-membership:test',
          requestId: randomUUID(),
        }),
      ),
    );
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(attempts.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'POS_MAPPING_VERSION_CONFLICT' },
    });
    const persisted = await ownerPool.query<{ version: string; audits: string }>(
      `SELECT mapping.version::text,
        (SELECT count(*)::text FROM audit_event audit
          WHERE audit.tenant_id=mapping.tenant_id AND audit.resource_id=mapping.id) audits
       FROM pos_store_mapping mapping
       WHERE mapping.tenant_id=$1 AND mapping.connection_id=$2 AND mapping.external_store_ref=$3`,
      [tenant, connection, externalStoreRef],
    );
    expect(persisted.rows[0]).toEqual({ version: '2', audits: '2' });
  });

  it('serializes concurrent first Store and Member mappings without unique violations', async () => {
    const actorRef = 'staff-membership:test';
    const concurrent = async (
      kind: 'store' | 'member',
      externalRef: string,
      targets: [string, string],
    ) =>
      Promise.allSettled(
        targets.map((targetId) =>
          kind === 'store'
            ? management.upsertStore({
                tenantId: tenant,
                connectionId: connection,
                externalStoreRef: externalRef,
                storeId: targetId,
                expectedVersion: null,
                actorRef,
                requestId: randomUUID(),
              })
            : management.upsertMember({
                tenantId: tenant,
                connectionId: connection,
                externalMemberRef: externalRef,
                membershipId: targetId,
                expectedVersion: null,
                actorRef,
                requestId: randomUUID(),
              }),
        ),
      );

    const storeSameRef = `${prefix}-concurrent-store-same`;
    const storeSame = await concurrent('store', storeSameRef, [store, store]);
    expect(
      storeSame.map((result) =>
        result.status === 'fulfilled' ? result.value.outcome : result.reason,
      ),
    ).toEqual(expect.arrayContaining(['CREATED', 'REPLAY']));

    const storeDifferentRef = `${prefix}-concurrent-store-different`;
    const storeDifferent = await concurrent('store', storeDifferentRef, [
      alternateStoreA,
      alternateStoreB,
    ]);
    expect(storeDifferent.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(storeDifferent.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'POS_MAPPING_VERSION_CONFLICT' },
    });

    const memberSameRef = `${prefix}-concurrent-member-same`;
    const memberSame = await concurrent('member', memberSameRef, [membership, membership]);
    expect(
      memberSame.map((result) =>
        result.status === 'fulfilled' ? result.value.outcome : result.reason,
      ),
    ).toEqual(expect.arrayContaining(['CREATED', 'REPLAY']));

    const memberDifferentRef = `${prefix}-concurrent-member-different`;
    const memberDifferent = await concurrent('member', memberDifferentRef, [
      membership,
      returnMembership,
    ]);
    expect(memberDifferent.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(memberDifferent.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'POS_MAPPING_VERSION_CONFLICT' },
    });

    const proof = await ownerPool.query<{
      external_ref: string;
      rows: string;
      version: string;
      audits: string;
    }>(
      `SELECT refs.external_ref,
        CASE WHEN refs.kind='STORE'
          THEN (SELECT count(*)::text FROM pos_store_mapping m
            WHERE m.tenant_id=$1 AND m.connection_id=$2 AND m.external_store_ref=refs.external_ref)
          ELSE (SELECT count(*)::text FROM pos_member_mapping m
            WHERE m.tenant_id=$1 AND m.connection_id=$2 AND m.external_member_ref=refs.external_ref)
        END rows,
        CASE WHEN refs.kind='STORE'
          THEN (SELECT max(version)::text FROM pos_store_mapping m
            WHERE m.tenant_id=$1 AND m.connection_id=$2 AND m.external_store_ref=refs.external_ref)
          ELSE (SELECT max(version)::text FROM pos_member_mapping m
            WHERE m.tenant_id=$1 AND m.connection_id=$2 AND m.external_member_ref=refs.external_ref)
        END version,
        (SELECT count(*)::text FROM audit_event audit
          WHERE audit.tenant_id=$1 AND audit.action=CASE refs.kind
            WHEN 'STORE' THEN 'pos.store-mapping-upserted'
            ELSE 'pos.member-mapping-upserted' END
          AND audit.details->>'connectionId'=$2::text
          AND audit.resource_id=CASE refs.kind
            WHEN 'STORE' THEN (SELECT id FROM pos_store_mapping m WHERE m.tenant_id=$1
              AND m.connection_id=$2 AND m.external_store_ref=refs.external_ref)
            ELSE (SELECT id FROM pos_member_mapping m WHERE m.tenant_id=$1
              AND m.connection_id=$2 AND m.external_member_ref=refs.external_ref) END) audits
       FROM (VALUES
         ('STORE'::text,$3::text),('STORE',$4),('MEMBER',$5),('MEMBER',$6)
       ) refs(kind,external_ref)`,
      [tenant, connection, storeSameRef, storeDifferentRef, memberSameRef, memberDifferentRef],
    );
    expect(proof.rows).toHaveLength(4);
    expect(proof.rows.every((row) => row.rows === '1' && row.version === '1')).toBe(true);
    expect(proof.rows.every((row) => row.audits === '1')).toBe(true);
  });

  it('waits for an unmapped Store then targeted mapping requeues and creates one POS VISIT credit', async () => {
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: 'visit-member',
      membershipId: membership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    const id = await inbox(
      base(
        `${prefix}-visit-event`,
        'VisitObserved',
        { visitRef: `${prefix}-visit`, externalMemberRef: 'visit-member' },
        'visit-store',
      ),
    );
    expect((await processor.processOnce()).waiting).toBeGreaterThanOrEqual(1);
    const state = await ownerPool.query(
      'SELECT status,last_error_code FROM pos_inbox WHERE id=$1',
      [id],
    );
    expect(state.rows[0]).toEqual({
      status: 'WAITING_MAPPING',
      last_error_code: 'STORE_MAPPING_REQUIRED',
    });
    await management.upsertStore({
      tenantId: tenant,
      connectionId: connection,
      externalStoreRef: 'visit-store',
      storeId: store,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    expect((await processor.processOnce()).processed).toBeGreaterThanOrEqual(1);
    const proof = await ownerPool.query(
      `SELECT i.status,a.source,a.kind,a.observed_minor,a.currency,
      (SELECT count(*)::text FROM ledger_entry e WHERE e.source_key='activity:'||a.id::text) credits
      FROM pos_inbox i JOIN activity a ON a.id=i.activity_id WHERE i.id=$1`,
      [id],
    );
    expect(proof.rows[0]).toEqual({
      status: 'PROCESSED',
      source: 'POS',
      kind: 'VISIT',
      observed_minor: null,
      currency: null,
      credits: '1',
    });
  });

  it('waits for an unmapped member, requeues it on mapping and never guesses a missing member ref', async () => {
    await mapDefaults();
    const unmapped = await inbox(
      base(`${prefix}-unmapped-member-event`, 'VisitObserved', {
        visitRef: `${prefix}-unmapped-member`,
        externalMemberRef: `${prefix}-member-later`,
      }),
    );
    await processor.processOnce();
    expect(
      (
        await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [
          unmapped,
        ])
      ).rows[0],
    ).toEqual({ status: 'WAITING_MAPPING', last_error_code: 'MEMBER_MAPPING_REQUIRED' });
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: `${prefix}-member-later`,
      membershipId: membership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    await processor.processOnce();
    expect(
      (await ownerPool.query('SELECT status FROM pos_inbox WHERE id=$1', [unmapped])).rows[0],
    ).toEqual({ status: 'PROCESSED' });

    const missing = await inbox(
      base(`${prefix}-missing-member-event`, 'VisitObserved', {
        visitRef: `${prefix}-missing-member`,
      }),
    );
    await processor.processOnce();
    expect(
      (await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [missing]))
        .rows[0],
    ).toEqual({
      status: 'WAITING_RECONCILIATION',
      last_error_code: 'MEMBER_REFERENCE_MISSING',
    });
  });

  it('requeues STORE_NOT_OPERATIONAL only after the matching Store mapping is corrected', async () => {
    const externalStoreRef = `${prefix}-corrective-store`;
    const externalMemberRef = `${prefix}-corrective-store-member`;
    await management.upsertStore({
      tenantId: tenant,
      connectionId: connection,
      externalStoreRef,
      storeId: correctiveStore,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef,
      membershipId: membership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    const suspendedAt = new Date('2026-09-25T00:30:00.000Z');
    await ownerPool.query(
      `UPDATE store SET status='SUSPENDED',suspended_at=$2,updated_at=$2,version=version+1
       WHERE id=$1`,
      [correctiveStore, suspendedAt],
    );
    const id = await inbox(
      base(
        `${prefix}-corrective-store-event`,
        'VisitObserved',
        { visitRef: `${prefix}-corrective-store-visit`, externalMemberRef },
        externalStoreRef,
      ),
    );
    await processor.processOnce();
    expect(
      (await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [id]))
        .rows[0],
    ).toEqual({ status: 'WAITING_RECONCILIATION', last_error_code: 'STORE_NOT_OPERATIONAL' });

    await management.upsertStore({
      tenantId: tenant,
      connectionId: connection,
      externalStoreRef,
      storeId: store,
      expectedVersion: 1n,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    expect(
      (
        await ownerPool.query(
          `SELECT inbox.status,inbox.last_error_code,reconciliation.status case_status
           FROM pos_inbox inbox JOIN pos_reconciliation_case reconciliation
             ON reconciliation.tenant_id=inbox.tenant_id AND reconciliation.inbox_id=inbox.id
           WHERE inbox.id=$1 AND reconciliation.reason='STORE_NOT_OPERATIONAL'`,
          [id],
        )
      ).rows[0],
    ).toEqual({ status: 'RECEIVED', last_error_code: null, case_status: 'OPEN' });
    await processor.processOnce();
    expect(
      (
        await ownerPool.query(
          `SELECT inbox.status,reconciliation.status case_status,reconciliation.resolution,
            (SELECT count(*)::text FROM activity WHERE tenant_id=$2
              AND source_ref=$3) activities,
            (SELECT count(*)::text FROM ledger_entry entry JOIN activity activity
              ON entry.source_key='activity:'||activity.id::text
              WHERE activity.tenant_id=$2 AND activity.source_ref=$3) credits
           FROM pos_inbox inbox JOIN pos_reconciliation_case reconciliation
             ON reconciliation.tenant_id=inbox.tenant_id AND reconciliation.inbox_id=inbox.id
           WHERE inbox.id=$1 AND reconciliation.reason='STORE_NOT_OPERATIONAL'`,
          [id, tenant, posBusinessSource('visit', connection, `${prefix}-corrective-store-visit`)],
        )
      ).rows[0],
    ).toEqual({
      status: 'PROCESSED',
      case_status: 'RESOLVED',
      resolution: 'AUTO_REPROCESSED',
      activities: '1',
      credits: '1',
    });
  });

  it('requeues MEMBERSHIP_NOT_ELIGIBLE only after the matching Member mapping is corrected', async () => {
    await mapDefaults();
    const externalMemberRef = `${prefix}-corrective-member`;
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef,
      membershipId: correctiveMembership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    const suspendedAt = new Date('2026-09-25T00:30:00.000Z');
    await ownerPool.query(
      `UPDATE membership SET status='SUSPENDED',suspended_at=$2,updated_at=$2 WHERE id=$1`,
      [correctiveMembership, suspendedAt],
    );
    const id = await inbox(
      base(`${prefix}-corrective-member-event`, 'VisitObserved', {
        visitRef: `${prefix}-corrective-member-visit`,
        externalMemberRef,
      }),
    );
    await processor.processOnce();
    expect(
      (await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [id]))
        .rows[0],
    ).toEqual({
      status: 'WAITING_RECONCILIATION',
      last_error_code: 'MEMBERSHIP_NOT_ELIGIBLE',
    });

    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef,
      membershipId: membership,
      expectedVersion: 1n,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    expect(
      (
        await ownerPool.query(
          `SELECT inbox.status,reconciliation.status case_status
           FROM pos_inbox inbox JOIN pos_reconciliation_case reconciliation
             ON reconciliation.tenant_id=inbox.tenant_id AND reconciliation.inbox_id=inbox.id
           WHERE inbox.id=$1 AND reconciliation.reason='MEMBERSHIP_NOT_ELIGIBLE'`,
          [id],
        )
      ).rows[0],
    ).toEqual({ status: 'RECEIVED', case_status: 'OPEN' });
    await processor.processOnce();
    expect(
      (
        await ownerPool.query(
          `SELECT inbox.status,reconciliation.status case_status,reconciliation.resolution,
            (SELECT count(*)::text FROM activity WHERE tenant_id=$2 AND source_ref=$3) activities
           FROM pos_inbox inbox JOIN pos_reconciliation_case reconciliation
             ON reconciliation.tenant_id=inbox.tenant_id AND reconciliation.inbox_id=inbox.id
           WHERE inbox.id=$1 AND reconciliation.reason='MEMBERSHIP_NOT_ELIGIBLE'`,
          [id, tenant, posBusinessSource('visit', connection, `${prefix}-corrective-member-visit`)],
        )
      ).rows[0],
    ).toEqual({
      status: 'PROCESSED',
      case_status: 'RESOLVED',
      resolution: 'AUTO_REPROCESSED',
      activities: '1',
    });
  });

  it('deduplicates a POS visit by business reference across different event IDs', async () => {
    await mapDefaults();
    const visitRef = `${prefix}-business-visit`;
    const first = await inbox(
      base(`${prefix}-business-visit-a`, 'VisitObserved', {
        visitRef,
        externalMemberRef: 'visit-member',
      }),
    );
    await processor.processOnce();
    const second = await inbox(
      base(`${prefix}-business-visit-b`, 'VisitObserved', {
        visitRef,
        externalMemberRef: 'visit-member',
      }),
    );
    await processor.processOnce();
    const sourceRef = posBusinessSource('visit', connection, visitRef);
    const proof = await ownerPool.query(
      `SELECT
        (SELECT count(*)::text FROM activity WHERE tenant_id=$1 AND source_ref=$2) activities,
        (SELECT count(*)::text FROM ledger_entry entry JOIN activity activity
          ON entry.source_key='activity:'||activity.id::text
          WHERE activity.tenant_id=$1 AND activity.source_ref=$2) credits,
        (SELECT count(*)::text FROM pos_inbox WHERE id=ANY($3::uuid[]) AND status='PROCESSED') processed`,
      [tenant, sourceRef, [first, second]],
    );
    expect(proof.rows[0]).toEqual({ activities: '1', credits: '1', processed: '2' });
  });

  it('reconciles a full return received before its sale to a net zero balance', async () => {
    await mapDefaults();
    const saleRef = `${prefix}-sale-return`;
    const returnId = await inbox(
      base(`${prefix}-return-event`, 'SaleReversed', {
        reversalRef: `${prefix}-return`,
        originalSaleRef: saleRef,
        externalMemberRef: 'external-member',
        reversedMinor: '10000',
        currency: 'MAD',
      }),
    );
    expect(await processor.processOnce()).toMatchObject({ claimed: 1, waiting: 1 });
    expect(
      (
        await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [
          returnId,
        ])
      ).rows[0],
    ).toEqual({ status: 'WAITING_RECONCILIATION', last_error_code: 'ORIGINAL_SALE_NOT_FOUND' });
    const saleId = await inbox(
      base(`${prefix}-sale-event`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '10000',
        currency: 'MAD',
      }),
    );
    expect(await processor.processOnce()).toMatchObject({ claimed: 1, processed: 1 });
    expect(await processor.processOnce()).toMatchObject({ claimed: 1, processed: 1 });
    const proof = await ownerPool.query(
      `SELECT
      (SELECT status FROM pos_inbox WHERE id=$1) return_status,
      (SELECT status FROM pos_inbox WHERE id=$2) sale_status,
      (SELECT count(*)::text FROM activity WHERE tenant_id=$3 AND source_ref=$4) activities,
      (SELECT count(*)::text FROM ledger_entry e JOIN activity a ON e.source_key='activity:'||a.id::text
        WHERE a.tenant_id=$3 AND a.source_ref=$4 AND e.entry_kind='CREDIT') credits,
      (SELECT count(*)::text FROM activity_reversal WHERE tenant_id=$3 AND source_ref=$5) returns,
      (SELECT count(*)::text FROM ledger_entry WHERE tenant_id=$3 AND entry_kind='DEBIT' AND source_key LIKE 'adjustment:%') debits,
      (SELECT balance::text FROM loyalty_account WHERE tenant_id=$3 AND membership_id=$6) balance`,
      [
        returnId,
        saleId,
        tenant,
        `pos-sale:v1:${createHash('sha256').update(`${connection.length}:${connection}${saleRef.length}:${saleRef}`).digest('hex')}`,
        `pos-return:v1:${createHash('sha256')
          .update(`${connection.length}:${connection}${`${prefix}-return`.length}:${prefix}-return`)
          .digest('hex')}`,
        returnMembership,
      ],
    );
    expect(proof.rows[0]).toMatchObject({
      return_status: 'PROCESSED',
      sale_status: 'PROCESSED',
      activities: '1',
      credits: '1',
      returns: '1',
      debits: '1',
      balance: '0',
    });
  });

  it('keeps partial, currency mismatch and over-return explicit without an automatic debit', async () => {
    let partialInboxId: string | null = null;
    for (const [suffix, minor, currency, reason] of [
      ['partial', '2500', 'MAD', 'PARTIAL_RETURN_REQUIRES_LOYALTY_DECISION'],
      ['currency', '10000', 'EUR', 'RETURN_CURRENCY_MISMATCH'],
      ['over', '12000', 'MAD', 'RETURN_AMOUNT_EXCEEDS_SALE'],
    ] as const) {
      const scenarioSale = `${prefix}-sale-${suffix}`;
      await inbox(
        base(`${prefix}-sale-${suffix}-event`, 'SaleObserved', {
          saleRef: scenarioSale,
          externalMemberRef: 'external-member',
          amountMinor: '10000',
          currency: 'MAD',
        }),
      );
      await processor.processOnce();
      const id = await inbox(
        base(`${prefix}-${suffix}-event`, 'SaleReversed', {
          reversalRef: `${prefix}-${suffix}`,
          originalSaleRef: scenarioSale,
          externalMemberRef: 'external-member',
          reversedMinor: minor,
          currency,
        }),
      );
      if (suffix === 'partial') partialInboxId = id;
      await processor.processOnce();
      expect(
        (
          await ownerPool.query(
            'SELECT status,last_error_code,adjustment_id FROM pos_inbox WHERE id=$1',
            [id],
          )
        ).rows[0],
      ).toEqual({ status: 'WAITING_RECONCILIATION', last_error_code: reason, adjustment_id: null });
    }
    expect(partialInboxId).not.toBeNull();
    await management.upsertStore({
      tenantId: tenant,
      connectionId: connection,
      externalStoreRef: 'external-store',
      storeId: store,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: 'external-member',
      membershipId: returnMembership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    expect(
      (
        await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [
          partialInboxId,
        ])
      ).rows[0],
    ).toEqual({
      status: 'WAITING_RECONCILIATION',
      last_error_code: 'PARTIAL_RETURN_REQUIRES_LOYALTY_DECISION',
    });
  });

  it('requeues RETURN_MEMBER_MISMATCH after an explicit corrective Member remap', async () => {
    const saleRef = `${prefix}-member-mismatch-sale`;
    const memberRef = `${prefix}-member-mismatch-ref`;
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: memberRef,
      membershipId: membership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    const saleId = await inbox(
      base(`${prefix}-member-mismatch-sale-event`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '10000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    expect(
      (await ownerPool.query('SELECT status FROM pos_inbox WHERE id=$1', [saleId])).rows[0],
    ).toEqual({ status: 'PROCESSED' });
    const id = await inbox(
      base(`${prefix}-member-mismatch-return-event`, 'SaleReversed', {
        reversalRef: `${prefix}-member-mismatch-return`,
        originalSaleRef: saleRef,
        externalMemberRef: memberRef,
        reversedMinor: '10000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    expect(
      (await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [id]))
        .rows[0],
    ).toEqual({ status: 'WAITING_RECONCILIATION', last_error_code: 'RETURN_MEMBER_MISMATCH' });

    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: memberRef,
      membershipId: returnMembership,
      expectedVersion: 1n,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    expect(
      (
        await ownerPool.query(
          `SELECT inbox.status,reconciliation.status case_status
           FROM pos_inbox inbox JOIN pos_reconciliation_case reconciliation
             ON reconciliation.tenant_id=inbox.tenant_id AND reconciliation.inbox_id=inbox.id
           WHERE inbox.id=$1 AND reconciliation.reason='RETURN_MEMBER_MISMATCH'`,
          [id],
        )
      ).rows[0],
    ).toEqual({ status: 'RECEIVED', case_status: 'OPEN' });
    await processor.processOnce();
    expect(
      (
        await ownerPool.query(
          `SELECT inbox.status,reconciliation.status case_status,reconciliation.resolution,
            (SELECT count(*)::text FROM activity_reversal reversal
              WHERE reversal.tenant_id=$2 AND reversal.source_ref=$3) adjustments
           FROM pos_inbox inbox JOIN pos_reconciliation_case reconciliation
             ON reconciliation.tenant_id=inbox.tenant_id AND reconciliation.inbox_id=inbox.id
           WHERE inbox.id=$1 AND reconciliation.reason='RETURN_MEMBER_MISMATCH'`,
          [id, tenant, posBusinessSource('return', connection, `${prefix}-member-mismatch-return`)],
        )
      ).rows[0],
    ).toEqual({
      status: 'PROCESSED',
      case_status: 'RESOLVED',
      resolution: 'AUTO_REPROCESSED',
      adjustments: '1',
    });
  });

  it('allows only one claim while concurrent workers race', async () => {
    const id = await inbox(
      base(`${prefix}-concurrent-event`, 'VisitObserved', {
        visitRef: `${prefix}-concurrent`,
        externalMemberRef: 'external-member',
      }),
    );
    const repository = new PostgresPosInboxRepository(workerPool, runtimePool);
    const claims = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        repository.claim({ owner: `racer-${index}`, now: new Date(), leaseMs: 5_000, limit: 1 }),
      ),
    );
    const [winner] = claims.flat().filter((claim) => claim.inboxId === id);
    expect(winner).toBeDefined();
    expect(claims.flat().filter((claim) => claim.inboxId === id)).toHaveLength(1);
    await repository.wait(
      winner!,
      'WAITING_RECONCILIATION',
      'POS_EVENT_PROCESSING_CONFLICT',
      new Date(),
    );
  });

  it('deduplicates the same saleRef across eventIds and reconciles incompatible content', async () => {
    const saleRef = `${prefix}-business-duplicate`;
    const first = await inbox(
      base(`${prefix}-business-a`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '5000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    const second = await inbox(
      base(`${prefix}-business-b`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '5000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    const processed = await ownerPool.query<{ status: string }>(
      'SELECT status FROM pos_inbox WHERE id=ANY($1::uuid[])',
      [[first, second]],
    );
    expect(processed.rows.every((row) => row.status === 'PROCESSED')).toBe(true);
    const conflict = await inbox(
      base(`${prefix}-business-c`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '6000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    expect(
      (
        await ownerPool.query('SELECT status,last_error_code FROM pos_inbox WHERE id=$1', [
          conflict,
        ])
      ).rows[0],
    ).toEqual({ status: 'WAITING_RECONCILIATION', last_error_code: 'SALE_REFERENCE_CONFLICT' });
    expect(
      (
        await ownerPool.query<{ count: string }>(
          'SELECT count(*)::text count FROM pos_sale_activity_link WHERE tenant_id=$1 AND sale_ref=$2',
          [tenant, saleRef],
        )
      ).rows[0]?.count,
    ).toBe('1');
  });

  it('recovers after a CREDIT commit before inbox finalization', async () => {
    const saleRef = `${prefix}-credit-crash`;
    const id = await inbox(
      base(`${prefix}-credit-crash-event`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '7000',
        currency: 'MAD',
      }),
    );
    const repository = new PostgresPosInboxRepository(workerPool, runtimePool);
    const [creditClaim] = await repository.claim({
      owner: 'credit-crash',
      now: new Date(),
      leaseMs: 5_000,
      limit: 1,
    });
    expect(creditClaim?.inboxId).toBe(id);
    await new PostgresActivityCommandGateway(runtimePool).record({
      tenantId: tenant,
      idempotencyKey: `pos-inbox:${id}`,
      requestId: id,
      actorRef: `integration:pos:${connection}`,
      membershipId: returnMembership,
      storeId: store,
      kind: 'PURCHASE',
      source: 'POS',
      sourceRef: posBusinessSource('sale', connection, saleRef),
      occurredAt: new Date('2026-09-25T01:00:00.000Z'),
      observedMinor: 7000n,
      currency: 'MAD',
    });
    await ownerPool.query(
      "UPDATE pos_inbox SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    await processor.processOnce();
    const proof = await ownerPool.query(
      `SELECT i.status,
       (SELECT count(*)::text FROM activity a WHERE a.tenant_id=$2 AND a.source_ref=$3) activities,
       (SELECT count(*)::text FROM ledger_entry e JOIN activity a ON e.source_key='activity:'||a.id::text
          WHERE a.tenant_id=$2 AND a.source_ref=$3) credits
       FROM pos_inbox i WHERE i.id=$1`,
      [id, tenant, posBusinessSource('sale', connection, saleRef)],
    );
    expect(proof.rows[0]).toEqual({ status: 'PROCESSED', activities: '1', credits: '1' });
  });

  it('recovers after a RETURN commit before inbox finalization', async () => {
    const saleRef = `${prefix}-debit-crash`;
    const reversalRef = `${prefix}-debit-crash-return`;
    await inbox(
      base(`${prefix}-debit-sale-event`, 'SaleObserved', {
        saleRef,
        externalMemberRef: 'external-member',
        amountMinor: '8000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    const link = await ownerPool.query<{ activity_id: string; earned_quantity: string }>(
      `SELECT link.activity_id,activity.earned_quantity::text FROM pos_sale_activity_link link
       JOIN activity ON activity.id=link.activity_id WHERE link.tenant_id=$1 AND link.sale_ref=$2`,
      [tenant, saleRef],
    );
    const id = await inbox(
      base(`${prefix}-debit-return-event`, 'SaleReversed', {
        reversalRef,
        originalSaleRef: saleRef,
        externalMemberRef: 'external-member',
        reversedMinor: '8000',
        currency: 'MAD',
      }),
    );
    const repository = new PostgresPosInboxRepository(workerPool, runtimePool);
    const [debitClaim] = await repository.claim({
      owner: 'debit-crash',
      now: new Date(),
      leaseMs: 5_000,
      limit: 1,
    });
    expect(debitClaim?.inboxId).toBe(id);
    await new PostgresLoyaltyAdjustmentCommandGateway(runtimePool).record({
      tenantId: tenant,
      idempotencyKey: `pos-inbox:${id}`,
      requestId: id,
      actorRef: `integration:pos:${connection}`,
      activityId: link.rows[0]!.activity_id,
      kind: 'RETURN',
      sourceRef: posBusinessSource('return', connection, reversalRef),
      quantity: BigInt(link.rows[0]!.earned_quantity),
      reason: 'Full POS sale reversal observed.',
    });
    await ownerPool.query(
      "UPDATE pos_inbox SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [id],
    );
    await processor.processOnce();
    const proof = await ownerPool.query(
      `SELECT i.status,
       (SELECT count(*)::text FROM activity_reversal r WHERE r.tenant_id=$2 AND r.source_ref=$3) returns,
       (SELECT count(*)::text FROM ledger_entry e JOIN activity_reversal r ON e.source_key='adjustment:'||r.id::text
          WHERE r.tenant_id=$2 AND r.source_ref=$3) debits
       FROM pos_inbox i WHERE i.id=$1`,
      [id, tenant, posBusinessSource('return', connection, reversalRef)],
    );
    expect(proof.rows[0]).toEqual({ status: 'PROCESSED', returns: '1', debits: '1' });
  });

  it('preserves append-only history and exposes debt when earned units were spent before a full return', async () => {
    const saleRef = `${prefix}-spent-before-return`;
    const reversalRef = `${prefix}-spent-before-return-reversal`;
    await management.upsertMember({
      tenantId: tenant,
      connectionId: connection,
      externalMemberRef: `${prefix}-debt-member`,
      membershipId: debtMembership,
      expectedVersion: null,
      actorRef: 'staff-membership:test',
      requestId: randomUUID(),
    });
    await inbox(
      base(`${prefix}-spent-sale-event`, 'SaleObserved', {
        saleRef,
        externalMemberRef: `${prefix}-debt-member`,
        amountMinor: '9000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    const account = await ownerPool.query<{ id: string }>(
      `SELECT account.id FROM loyalty_account account
       WHERE account.tenant_id=$1 AND account.membership_id=$2 AND account.program_id=$3`,
      [tenant, debtMembership, program],
    );
    const spentAt = new Date();
    await new PostgresLoyaltyLedgerRepository(runtimePool).transaction(tenant, (transaction) =>
      transaction.postEntry(
        createLedgerEntry({
          id: randomUUID(),
          tenantId: tenant,
          accountId: account.rows[0]!.id,
          entryKind: 'DEBIT',
          quantity: -10n,
          sourceKey: `${prefix}-spent-before-return-debit`,
          occurredAt: spentAt,
          recordedAt: spentAt,
        }),
      ),
    );
    const returnId = await inbox(
      base(`${prefix}-spent-return-event`, 'SaleReversed', {
        reversalRef,
        originalSaleRef: saleRef,
        externalMemberRef: `${prefix}-debt-member`,
        reversedMinor: '9000',
        currency: 'MAD',
      }),
    );
    await processor.processOnce();
    const position = await withTenantTransaction(runtimePool, tenant, async (client) =>
      client.query<{ balance: string; available: string; debt: string }>(
        'SELECT balance::text,available::text,debt::text FROM fideleo_loyalty_position($1,$2,$3)',
        [tenant, account.rows[0]!.id, new Date()],
      ),
    );
    const history = await ownerPool.query<{ returns: string; debits: string }>(
      `SELECT
        (SELECT count(*)::text FROM activity_reversal WHERE tenant_id=$1 AND source_ref=$2) returns,
        (SELECT count(*)::text FROM ledger_entry entry JOIN activity_reversal reversal
          ON entry.source_key='adjustment:'||reversal.id::text
          WHERE reversal.tenant_id=$1 AND reversal.source_ref=$2) debits
       FROM pos_inbox WHERE id=$3 AND status='PROCESSED'`,
      [tenant, posBusinessSource('return', connection, reversalRef), returnId],
    );
    expect(position.rows[0]).toEqual({ balance: '-10', available: '0', debt: '10' });
    expect(history.rows[0]).toEqual({ returns: '1', debits: '1' });
  });

  it('never claims a quarantined inbox', async () => {
    const id = randomUUID();
    const event = base(`${prefix}-quarantined-event`, 'VisitObserved', {
      visitRef: `${prefix}-quarantined`,
      externalMemberRef: 'external-member',
    });
    await ownerPool.query(
      `INSERT INTO pos_inbox(id,tenant_id,connection_id,external_event_id,event_type,payload_hash,
        event_payload,received_at,status,quarantined_at,quarantine_reason,available_at)
       VALUES($1,$2,$3,$4,'VisitObserved',$5,$6,clock_timestamp(),'QUARANTINED',
        clock_timestamp(),'PAYLOAD_HASH_CONFLICT',clock_timestamp())`,
      [
        id,
        tenant,
        connection,
        event.eventId,
        createHash('sha256').update(JSON.stringify(event)).digest('hex'),
        event,
      ],
    );
    const claims = await new PostgresPosInboxRepository(workerPool, runtimePool).claim({
      owner: 'quarantine-proof',
      now: new Date(),
      leaseMs: 5_000,
      limit: 100,
    });
    expect(claims.some((claim) => claim.inboxId === id)).toBe(false);
    expect(
      (await ownerPool.query('SELECT status FROM pos_inbox WHERE id=$1', [id])).rows[0],
    ).toEqual({ status: 'QUARANTINED' });
  });
});
