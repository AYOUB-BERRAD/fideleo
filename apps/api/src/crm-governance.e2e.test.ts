import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { FastifyInstance } from 'fastify';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import {
  PostgresCrmGovernanceRepository,
  PostgresCrmExportProcessor,
  PostgresSegmentRepository,
  PostgresActivityCommandGateway,
  PostgresCustomerDataRightsRepository,
  withTenantTransaction,
} from '@fideleo/database';
import {
  crmExportDocumentSchema,
  type CrmExportJob,
  type Customer360List,
} from '@fideleo/contracts';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { createApiApplication } from './app';
const runtimeUrl =
    process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo',
  ownerUrl =
    process.env.DATABASE_MIGRATION_URL ??
    'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo',
  workerUrl =
    process.env.DATABASE_WORKER_URL ??
    'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
function pauseBefore(pool: Pool, prefix: string) {
  let enter!: () => void,
    resume!: () => void,
    paused = false;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const continuation = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const wrapped = new Proxy(pool, {
    get(target, key) {
      if (key !== 'connect') {
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(c, property) {
            if (property !== 'query') {
              const value = Reflect.get(c, property);
              return typeof value === 'function' ? value.bind(c) : value;
            }
            return async (...args: unknown[]) => {
              if (!paused && typeof args[0] === 'string' && args[0].trim().startsWith(prefix)) {
                paused = true;
                enter();
                await continuation;
              }
              return Reflect.apply(c.query, c, args);
            };
          },
        });
      };
    },
  });
  return { pool: wrapped, entered, resume };
}

describe('FID-48 CRM governance with real PostgreSQL', () => {
  const owner = new Pool({ connectionString: ownerUrl }),
    runtime = new Pool({ connectionString: runtimeUrl }),
    worker = new Pool({ connectionString: workerUrl });
  const processor = new PostgresCrmExportProcessor(worker, runtime),
    segments = new PostgresSegmentRepository(runtime),
    sessions = new FakeSessionAuthenticator();
  const tenant = randomUUID(),
    other = randomUUID(),
    store = randomUUID(),
    store2 = randomUUID(),
    program = randomUUID(),
    version = randomUUID(),
    members = Array.from({ length: 4 }, () => randomUUID()),
    customers = members.map(() => randomUUID()),
    staff = new Map<string, string>(),
    prefix = 'fid48-' + randomUUID();
  const base = new Date(Date.now() - 400 * 86400000);
  let server: FastifyInstance, close: () => Promise<void>;
  const route = (suffix: string, t = tenant) => `/v1/tenants/${t}/crm/${suffix}`;
  const headers = (role = 'OWNER') => ({ authorization: `Bearer ${role}` });
  const get = (suffix: string, role = 'OWNER', t = tenant) =>
    server.inject({ method: 'GET', url: route(suffix, t), headers: headers(role) });
  const create = (
    selection: unknown = { source: 'MEMBERSHIP', membershipId: members[0] },
    role = 'OWNER',
    key = randomUUID(),
  ) =>
    server.inject({
      method: 'POST',
      url: route('exports'),
      headers: { ...headers(role), 'idempotency-key': key },
      payload: selection as object,
    });
  const newJob = async (role = 'OWNER', member = members[0]) => {
    const response = await create({ source: 'MEMBERSHIP', membershipId: member }, role);
    expect(response.statusCode, response.body).toBe(202);
    return response.json<CrmExportJob>();
  };
  async function drain() {
    for (let i = 0; i < 100; i++) {
      if ((await processor.processDue()).claimed === 0) return;
    }
    throw new Error('Export queue did not drain');
  }
  beforeAll(async () => {
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    process.env.DATABASE_URL ??= runtimeUrl;
    for (const id of [tenant, other])
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'CRM',$1::uuid::text,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',$2,$2)`,
        [id, base],
      );
    for (const id of [store, store2])
      await owner.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,'Store',substring($1::uuid::text,1,8),'UTC','ACTIVE','{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',1,$3,$3)`,
        [id, tenant, base],
      );
    for (let i = 0; i < members.length; i++) {
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,$2,$3,'ACTIVE',$3,$3)`,
        [customers[i], `${prefix}-${i}@example.test`, base],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
        [members[i], tenant, customers[i], base],
      );
    }
    for (const role of ['OWNER', 'MANAGER', 'SCOPED_MANAGER', 'CASHIER', 'MARKETING', 'ANALYST']) {
      const user = randomUUID(),
        id = randomUUID();
      staff.set(role, id);
      sessions.register(role, prefix + role);
      await owner.query(
        `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at) VALUES($1,'workos',$2,'Staff','ACTIVE',$3,$3)`,
        [user, prefix + role, base],
      );
      await owner.query(
        `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at) VALUES($1,$2,$3,$4,'ACTIVE',$5,$6,$6)`,
        [
          id,
          tenant,
          user,
          role.replace('SCOPED_', ''),
          ['OWNER', 'MANAGER', 'MARKETING'].includes(role),
          base,
        ],
      );
      if (role.startsWith('SCOPED'))
        await owner.query(
          `INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at) VALUES($1,$2,$3,$4,$5)`,
          [randomUUID(), tenant, id, store, base],
        );
    }
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'CRM','ACTIVE',$3,$3)`,
      [program, tenant, base],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [version, tenant, program, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), tenant, version, base],
    );
    await withTenantTransaction(runtime, tenant, (c) =>
      c.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenant,
        program,
        version,
        base,
      ]),
    );
    for (const [i, st] of [
      [0, store],
      [1, store2],
    ] as const)
      await new PostgresActivityCommandGateway(runtime).record({
        tenantId: tenant,
        membershipId: members[i]!,
        storeId: st,
        kind: 'VISIT',
        source: 'STAFF',
        sourceRef: randomUUID(),
        occurredAt: new Date(Date.now() - 86400000),
        observedMinor: null,
        currency: null,
        idempotencyKey: randomUUID(),
        actorRef: 'staff-membership:' + staff.get('OWNER')!,
        requestId: randomUUID(),
      });
    const app = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await app.init();
    server = app.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    close = () => app.close();
  }, 30000);
  afterAll(async () => {
    if (close) await close();
    await Promise.all([owner.end(), runtime.end(), worker.end()]);
  });
  it('denies unauthorized roles, tenants and inactive sessions without role expansion', async () => {
    for (const role of ['CASHIER', 'MARKETING', 'ANALYST']) {
      expect((await create(undefined, role)).statusCode).toBe(403);
      expect((await get('policy', role)).statusCode).toBe(403);
      expect((await get('audit', role)).statusCode).toBe(403);
    }
    expect((await get('exports', 'OWNER', other)).statusCode).toBe(403);
    sessions.revokeToken('OWNER');
    expect((await create()).statusCode).toBe(401);
    sessions.restoreToken('OWNER');
    expect((await get('policy')).json()).toMatchObject({
      filePersistence: false,
      automaticDeletion: false,
      retentionStatus: 'PENDING_REVIEW',
      canReadAudit: true,
      retentionDays: { notes: null, noteRevisions: null, audit: null, exportMetadata: null },
    });
  });
  it('queues idempotently, prepares asynchronously and returns a minimal live document', async () => {
    const key = randomUUID(),
      responses = await Promise.all(
        Array.from({ length: 4 }, () => create(undefined, 'OWNER', key)),
      );
    expect(responses.every((r) => r.statusCode === 202)).toBe(true);
    const ids = responses.map((r) => r.json<CrmExportJob>().id);
    expect(new Set(ids).size).toBe(1);
    const id = ids[0]!;
    expect((await get(`exports/${id}/download`)).statusCode).toBe(409);
    expect(
      (await create({ source: 'MEMBERSHIP', membershipId: members[1] }, 'OWNER', key)).statusCode,
    ).toBe(409);
    await drain();
    const download = await get(`exports/${id}/download`);
    expect(download.statusCode, download.body).toBe(200);
    const doc = crmExportDocumentSchema.parse(download.json());
    expect(doc.items).toEqual([
      {
        membershipId: members[0],
        status: 'ACTIVE',
        joinedAt: base.toISOString(),
        verifiedEmail: `${prefix}-0@example.test`,
      },
    ]);
    expect(download.headers['cache-control']).toBe('no-store');
    expect(download.headers['content-disposition']).not.toContain('@');
    expect(doc.preparedAt).toBeTruthy();
    expect(doc.asOf >= doc.preparedAt).toBe(true);
    for (const value of [customers[0], 'subject', 'provider', 'note', 'definition', 'scope'])
      expect(download.body).not.toContain(value!);
    const audit = (
      await owner.query(
        'SELECT kind FROM crm_access_audit WHERE export_id=$1 ORDER BY occurred_at',
        [id],
      )
    ).rows.map((r) => r.kind);
    expect(audit).toEqual(['EXPORT_REQUESTED', 'EXPORT_PREPARED', 'EXPORT_DOWNLOADED']);
  });
  it('enforces 365-day store attachment even for a single member and excludes email for restricted Manager', async () => {
    expect(
      (await create({ source: 'MEMBERSHIP', membershipId: members[1] }, 'SCOPED_MANAGER'))
        .statusCode,
    ).toBe(404);
    expect(
      (await create({ source: 'MEMBERSHIP', membershipId: members[2] }, 'SCOPED_MANAGER'))
        .statusCode,
    ).toBe(404);
    const item = await newJob('SCOPED_MANAGER');
    await drain();
    const response = await get(`exports/${item.id}/download`, 'SCOPED_MANAGER');
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain('verifiedEmail');
    expect(response.json().items).toEqual([
      { membershipId: members[0], status: 'ACTIVE', joinedAt: base.toISOString() },
    ]);
    expect((await get(`exports/${item.id}/download`, 'OWNER')).statusCode).toBe(404);
  });
  it('uses the saved segment version and keeps its definition when the live segment changes', async () => {
    const value = await segments.save(tenant, staff.get('OWNER')!, {
      name: 'CRM ' + randomUUID(),
      definition: { version: 1, storeIds: [store], rules: [] },
    });
    expect(
      (await create({ source: 'SEGMENT', segmentId: value.id, segmentVersion: value.version + 1 }))
        .statusCode,
    ).toBe(412);
    const response = await create({
      source: 'SEGMENT',
      segmentId: value.id,
      segmentVersion: value.version,
    });
    const item = response.json<CrmExportJob>();
    expect(response.statusCode, response.body).toBe(202);
    await segments.save(
      tenant,
      staff.get('OWNER')!,
      { name: value.name, definition: { version: 1, storeIds: [store2], rules: [] } },
      value.id,
      value.version,
    );
    await drain();
    const download = await get(`exports/${item.id}/download`);
    expect(download.statusCode, download.body).toBe(200);
    expect(download.json().items.map((x: { membershipId: string }) => x.membershipId)).toEqual([
      members[0],
    ]);
    expect(download.json().source.segmentVersion).toBe(1);
  });
  it('rejects downloads after revocation, scope change or promotion instead of broadening an old job', async () => {
    const item = await newJob('SCOPED_MANAGER');
    await drain();
    const id = staff.get('SCOPED_MANAGER')!;
    try {
      await owner.query(
        'UPDATE staff_membership SET all_stores=true,updated_at=clock_timestamp() WHERE id=$1',
        [id],
      );
      expect((await get(`exports/${item.id}/download`, 'SCOPED_MANAGER')).statusCode).toBe(403);
      expect((await get('exports', 'SCOPED_MANAGER')).json().items).not.toContainEqual(
        expect.objectContaining({ id: item.id }),
      );
      await owner.query(
        "UPDATE staff_membership SET status='REVOKED',revoked_at=statement_timestamp(),updated_at=statement_timestamp() WHERE id=$1",
        [id],
      );
      expect((await get(`exports/${item.id}/download`, 'SCOPED_MANAGER')).statusCode).toBe(403);
    } finally {
      await owner.query(
        "UPDATE staff_membership SET status='ACTIVE',revoked_at=NULL,all_stores=false,updated_at=statement_timestamp() WHERE id=$1",
        [id],
      );
    }
  });
  it('keeps Owner journal access separate from Manager own jobs and download permissions', async () => {
    const owned = await newJob('OWNER'),
      managed = await newJob('MANAGER');
    await drain();
    const list = (await get('exports', 'MANAGER')).json();
    expect(list.items.every((x: CrmExportJob) => x.requestedBy === staff.get('MANAGER'))).toBe(
      true,
    );
    expect((await get(`exports/${owned.id}`, 'MANAGER')).statusCode).toBe(404);
    expect((await get(`exports/${managed.id}/download`, 'OWNER')).statusCode).toBe(404);
    expect((await get('audit', 'MANAGER')).statusCode).toBe(403);
    const audit = await get('audit?limit=1&kind=EXPORT_REQUESTED');
    expect(audit.statusCode, audit.body).toBe(200);
    const next = await get(
      'audit?limit=1&kind=EXPORT_REQUESTED&cursor=' + encodeURIComponent(audit.json().nextCursor),
    );
    expect(next.json().items[0].id).not.toBe(audit.json().items[0].id);
    expect(audit.body).not.toContain('@');
    expect(audit.body).not.toContain('body');
  });
  it('rejects impossible dates in export and audit cursors with a controlled422', async () => {
    await newJob('OWNER');
    await newJob('OWNER');
    for (const endpoint of ['exports', 'audit']) {
      const first = await get(`${endpoint}?limit=1`);
      expect(first.statusCode, first.body).toBe(200);
      const original = JSON.parse(Buffer.from(first.json().nextCursor, 'base64url').toString());
      for (const field of ['at', 'asOf']) {
        for (const date of ['2026-02-30T00:00:00.000000Z', '0000-01-01T00:00:00.000Z']) {
          const cursor = Buffer.from(JSON.stringify({ ...original, [field]: date })).toString(
            'base64url',
          );
          const response = await get(`${endpoint}?limit=1&cursor=${cursor}`);
          expect(response.statusCode, response.body).toBe(422);
          expect(response.json().code).toBe('CRM_INVALID');
        }
      }
    }
  });
  it('rechecks lifecycle at download and never retains an old email artifact', async () => {
    const item = await newJob('OWNER', members[2]);
    await drain();
    const rights = new PostgresCustomerDataRightsRepository(runtime);
    await rights.requestErasure({
      id: randomUUID(),
      customerId: customers[2]!,
      requestedAt: new Date(),
    });
    await rights.applyErasure({ id: randomUUID(), customerId: customers[2]! });
    const response = await get(`exports/${item.id}/download`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items[0].verifiedEmail).toBeNull();
    expect(response.body).not.toContain(`${prefix}-2`);
    expect(response.body).not.toContain('erased+');
  });
  it('enforces expiration at the exact boundary and a fresh audience size bound', async () => {
    const item = await newJob();
    await drain();
    const boundary = new Date(item.expiresAt);
    await expect(
      new PostgresCrmGovernanceRepository(runtime, { now: () => boundary }).download(
        tenant,
        staff.get('OWNER')!,
        item.id,
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'CRM_EXPORT_EXPIRED' });
    const segment = await segments.save(tenant, staff.get('OWNER')!, {
      name: 'limit ' + randomUUID(),
      definition: { version: 1, storeIds: null, rules: [] },
    });
    const limited = new PostgresCrmGovernanceRepository(runtime, { maxRows: 1 });
    const pending = await limited.create(
      tenant,
      staff.get('OWNER')!,
      randomUUID(),
      { source: 'SEGMENT', segmentId: segment.id, segmentVersion: 1 },
      randomUUID(),
    );
    await drain();
    expect((await get(`exports/${pending.id}`)).json()).toMatchObject({
      status: 'FAILED',
      failureCode: 'LIMIT_EXCEEDED',
    });
  });
  it('worker claims are exclusive, expired leases retry and revoked principals fail safely', async () => {
    const item = await newJob('MANAGER');
    const claims = await Promise.all([
      worker.query('SELECT * FROM fideleo_claim_crm_exports(100)'),
      worker.query('SELECT * FROM fideleo_claim_crm_exports(100)'),
    ]);
    const matching = claims.flatMap((r) => r.rows).filter((r) => r.id === item.id);
    expect(matching).toHaveLength(1);
    await owner.query(
      "UPDATE crm_export_job SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [item.id],
    );
    await owner.query(
      "UPDATE staff_membership SET status='SUSPENDED',updated_at=clock_timestamp() WHERE id=$1",
      [staff.get('MANAGER')],
    );
    try {
      await drain();
      expect(
        (await owner.query('SELECT status,failure_code FROM crm_export_job WHERE id=$1', [item.id]))
          .rows[0],
      ).toEqual({ status: 'FAILED', failure_code: 'ACCESS_CHANGED' });
    } finally {
      await owner.query(
        "UPDATE staff_membership SET status='ACTIVE',updated_at=clock_timestamp() WHERE id=$1",
        [staff.get('MANAGER')],
      );
    }
  });
  it('audits CRM reads atomically, omits note text and removes PII from URL errors and cursors', async () => {
    const email = `${prefix}-0@example.test`,
      searchUrl = `/v1/tenants/${tenant}/memberships/search`;
    const legacy = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenant}/memberships?search=${encodeURIComponent(email)}`,
      headers: headers(),
    });
    expect(legacy.statusCode).toBe(422);
    expect(legacy.body).not.toContain(email);
    expect(legacy.body).not.toContain(encodeURIComponent(email));
    expect(legacy.json().instance).toBe('/v1/tenants/:tenantId/memberships');
    const response = await server.inject({
      method: 'POST',
      url: searchUrl,
      headers: headers(),
      payload: { search: email, limit: 1 },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<Customer360List>().items[0]?.membershipId).toBe(members[0]);
    const page = await server.inject({
      method: 'POST',
      url: searchUrl,
      headers: headers(),
      payload: { limit: 1 },
    });
    const cursor = page.json<Customer360List>().nextCursor!;
    expect(Buffer.from(cursor, 'base64url').toString()).not.toContain('@');
    const note = 'Private note ' + randomUUID();
    const created = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenant}/memberships/${members[0]}/notes`,
      headers: headers(),
      payload: { body: note },
    });
    expect(created.statusCode, created.body).toBe(201);
    const journal = await get('audit?limit=50');
    expect(journal.body).not.toContain(note);
    expect(journal.body).not.toContain(email);
    expect(journal.json().items.some((e: { kind: string }) => e.kind === 'NOTE_CREATED')).toBe(
      true,
    );
    expect(journal.json().items.some((e: { kind: string }) => e.kind === 'CRM_LIST')).toBe(true);
  });
  it('forces RLS and protects audits and worker entry points at runtime', async () => {
    expect((await runtime.query('SELECT * FROM crm_export_job')).rows).toEqual([]);
    await expect(runtime.query('SELECT * FROM crm_access_audit')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      runtime.query('SELECT * FROM fideleo_claim_crm_exports(10)'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(worker.query('SELECT * FROM crm_export_job')).rejects.toMatchObject({
      code: '42501',
    });
    expect(
      (
        await owner.query(
          "SELECT relforcerowsecurity FROM pg_class WHERE relname IN ('crm_export_job','crm_access_audit')",
        )
      ).rows.every((r) => r.relforcerowsecurity),
    ).toBe(true);
    await expect(
      owner.query('UPDATE crm_access_audit SET item_count=0 WHERE tenant_id=$1', [tenant]),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('rejects idempotent replay metadata after downgrade or promotion', async () => {
    const key = randomUUID(),
      value = { source: 'MEMBERSHIP', membershipId: members[0] };
    const first = await create(value, 'MANAGER', key);
    expect(first.statusCode, first.body).toBe(202);
    await drain();
    try {
      await owner.query(
        'UPDATE staff_membership SET all_stores=false,updated_at=clock_timestamp() WHERE id=$1',
        [staff.get('MANAGER')],
      );
      await owner.query(
        'INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at) VALUES($1,$2,$3,$4,clock_timestamp())',
        [randomUUID(), tenant, staff.get('MANAGER'), store],
      );
      const repeat = await create(value, 'MANAGER', key);
      expect(repeat.statusCode, repeat.body).toBe(403);
      expect(repeat.body).not.toContain('preparedCount');
    } finally {
      await owner.query('DELETE FROM staff_store_scope WHERE staff_membership_id=$1', [
        staff.get('MANAGER'),
      ]);
      await owner.query(
        'UPDATE staff_membership SET all_stores=true,updated_at=clock_timestamp() WHERE id=$1',
        [staff.get('MANAGER')],
      );
    }
  });
  it('rejects fresh audience growth after READY without truncating a successful export', async () => {
    const value = await segments.save(tenant, staff.get('OWNER')!, {
      name: 'growth ' + randomUUID(),
      definition: { version: 1, storeIds: [store2], rules: [] },
    });
    const item = await new PostgresCrmGovernanceRepository(runtime, { maxRows: 1 }).create(
      tenant,
      staff.get('OWNER')!,
      randomUUID(),
      { source: 'SEGMENT', segmentId: value.id, segmentVersion: 1 },
      randomUUID(),
    );
    await drain();
    expect((await get(`exports/${item.id}`)).json().status).toBe('READY');
    await new PostgresActivityCommandGateway(runtime).record({
      tenantId: tenant,
      membershipId: members[3]!,
      storeId: store2,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: randomUUID(),
      occurredAt: new Date(),
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: 'staff-membership:' + staff.get('OWNER')!,
      requestId: randomUUID(),
    });
    const response = await get(`exports/${item.id}/download`);
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().code).toBe('CRM_EXPORT_LIMIT');
    expect(response.body).not.toContain('verifiedEmail');
  });
  it('withholds CRM response and rolls back when the audit write fails', async () => {
    const suffix = randomUUID().replaceAll('-', ''),
      name = 'fid48_audit_failure_' + suffix;
    const before = await owner.query('SELECT count(*) FROM crm_access_audit WHERE tenant_id=$1', [
      tenant,
    ]);
    await owner.query(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Audit unavailable.' USING ERRCODE='42501'; END $$`,
    );
    await owner.query(
      `CREATE TRIGGER ${name} BEFORE INSERT ON crm_access_audit FOR EACH ROW WHEN (NEW.tenant_id='${tenant}'::uuid AND NEW.kind='CRM_LIST') EXECUTE FUNCTION ${name}()`,
    );
    try {
      const response = await server.inject({
        method: 'POST',
        url: `/v1/tenants/${tenant}/memberships/search`,
        headers: headers(),
        payload: { limit: 20 },
      });
      expect(response.statusCode, response.body).toBe(403);
      expect(response.body).not.toContain('verifiedEmail');
      expect(response.body).not.toContain('@example.test');
      expect(
        (await owner.query('SELECT count(*) FROM crm_access_audit WHERE tenant_id=$1', [tenant]))
          .rows,
      ).toEqual(before.rows);
    } finally {
      await owner.query(`DROP TRIGGER ${name} ON crm_access_audit`);
      await owner.query(`DROP FUNCTION ${name}()`);
    }
  });
  it('refuses a principal revoked after the snapshot but before the authorization lock', async () => {
    const item = await newJob('MANAGER');
    await drain();
    const controlled = pauseBefore(runtime, 'SELECT fideleo_crm_actor');
    const pending = new PostgresCrmGovernanceRepository(controlled.pool).download(
      tenant,
      staff.get('MANAGER')!,
      item.id,
      randomUUID(),
    );
    const assertion = expect(pending).rejects.toMatchObject({ code: 'CRM_ACCESS_CHANGED' });
    await controlled.entered;
    try {
      await owner.query(
        "UPDATE staff_membership SET status='SUSPENDED',updated_at=clock_timestamp() WHERE id=$1",
        [staff.get('MANAGER')],
      );
      controlled.resume();
      await assertion;
    } finally {
      controlled.resume();
      await owner.query(
        "UPDATE staff_membership SET status='ACTIVE',updated_at=clock_timestamp() WHERE id=$1",
        [staff.get('MANAGER')],
      );
    }
  });
  it('does not emit snapshot PII when closure commits before Customer locking', async () => {
    const item = await newJob('OWNER', members[3]);
    await drain();
    const controlled = pauseBefore(runtime, 'SELECT m.id AS membership_id');
    const pending = new PostgresCrmGovernanceRepository(controlled.pool).download(
      tenant,
      staff.get('OWNER')!,
      item.id,
      randomUUID(),
    );
    const assertion = expect(pending).rejects.toMatchObject({ code: 'CRM_ACCESS_CHANGED' });
    await controlled.entered;
    try {
      await new PostgresCustomerDataRightsRepository(runtime).closeCustomer(
        customers[3]!,
        new Date(),
      );
      controlled.resume();
      await assertion;
    } finally {
      controlled.resume();
    }
    const response = await get(`exports/${item.id}/download`);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items[0].verifiedEmail).toBeNull();
  });
  it('exports a single attached member for a Manager with more than50 assigned stores', async () => {
    const extra: string[] = [];
    for (let i = 0; i < 50; i++) {
      const id = randomUUID();
      extra.push(id);
      await owner.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,'Extra',substring($1::uuid::text,1,8),'UTC','ACTIVE','{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',1,$3,$3)`,
        [id, tenant, base],
      );
      await owner.query(
        'INSERT INTO staff_store_scope(id,tenant_id,staff_membership_id,store_id,created_at) VALUES($1,$2,$3,$4,$5)',
        [randomUUID(), tenant, staff.get('SCOPED_MANAGER'), id, base],
      );
    }
    try {
      const item = await newJob('SCOPED_MANAGER');
      await drain();
      const response = await get(`exports/${item.id}/download`, 'SCOPED_MANAGER');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items).toHaveLength(1);
      expect(response.body).not.toContain('verifiedEmail');
    } finally {
      await owner.query(
        'DELETE FROM staff_store_scope WHERE staff_membership_id=$1 AND store_id=ANY($2::uuid[])',
        [staff.get('SCOPED_MANAGER'), extra],
      );
    }
  });
});
