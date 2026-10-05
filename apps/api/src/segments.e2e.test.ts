import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { FastifyInstance } from 'fastify';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import {
  PostgresActivityCommandGateway,
  PostgresLoyaltyAdjustmentCommandGateway,
  PostgresSegmentRepository,
  PostgresCustomerDataRightsRepository,
  readMembershipTierInTransaction,
  PostgresTierGateway,
  withTenantTransaction,
  withCustomerTenantTransaction,
} from '@fideleo/database';
import {
  segmentPreviewSchema,
  type SegmentDefinition,
  type SegmentPreview,
  type Segment,
  type SegmentList,
} from '@fideleo/contracts';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { createApiApplication } from './app';
const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const prefix = `fid47-${randomUUID().slice(0, 8)}`;
const anchor = new Date(),
  day = 86400000,
  ago = (days: number) => new Date(anchor.getTime() - days * day),
  base = ago(400);
describe('FID-47 real PostgreSQL/API segments', () => {
  const owner = new Pool({ connectionString: ownerUrl }),
    runtime = new Pool({ connectionString: runtimeUrl, max: 8 }),
    worker = new Pool({ connectionString: workerUrl });
  const repository = new PostgresSegmentRepository(runtime, () => anchor),
    sessions = new FakeSessionAuthenticator();
  const tenant = randomUUID(),
    otherTenant = randomUUID(),
    store = randomUUID(),
    store2 = randomUUID(),
    foreignStore = randomUUID(),
    program = randomUUID(),
    version = randomUUID(),
    bronze = randomUUID(),
    gold = randomUUID();
  const names = [
    'recent',
    'old40',
    'onlyS2',
    'none',
    'ancient',
    'boundary',
    'partial',
    'full',
    'suspended',
    'closed',
    'shared',
  ] as const;
  const members = Object.fromEntries(names.map((name) => [name, randomUUID()])),
    customers = Object.fromEntries(names.map((name) => [name, randomUUID()]));
  const staff = new Map<string, string>();
  let server: FastifyInstance;
  let close: () => Promise<void>;
  let sharedOther: string;
  const definition = (
    rules: SegmentDefinition['rules'] = [],
    storeIds: string[] | null = [store],
  ): SegmentDefinition => ({ version: 1, storeIds, rules });
  const preview = (value = definition(), role = 'OWNER', cursor?: string, limit = 50) =>
    repository.preview(tenant, staff.get(role)!, {
      definition: value,
      limit,
      ...(cursor ? { cursor } : {}),
    });
  const ids = (value: SegmentPreview) => value.items.map((x) => x.membershipId).sort();
  const route = (suffix = '', t = tenant) => `/v1/tenants/${t}/segments${suffix}`;
  const get = (suffix = '', role = 'OWNER', t = tenant) =>
    server.inject({
      method: 'GET',
      url: route(suffix, t),
      headers: { authorization: `Bearer ${role}` },
    });
  const post = (suffix: string, body: unknown, role = 'OWNER') =>
    server.inject({
      method: 'POST',
      url: route(suffix),
      headers: { authorization: `Bearer ${role}` },
      payload: body as Record<string, unknown>,
    });
  async function activity(member: string, st = store, days = 1) {
    const result = await new PostgresActivityCommandGateway(
      runtime,
      () => anchor,
      randomUUID,
    ).record({
      tenantId: tenant,
      membershipId: member,
      storeId: st,
      kind: 'VISIT',
      source: 'STAFF',
      sourceRef: randomUUID(),
      occurredAt: ago(days),
      observedMinor: null,
      currency: null,
      idempotencyKey: randomUUID(),
      actorRef: 'staff-membership:' + staff.get('OWNER')!,
      requestId: randomUUID(),
    });
    return result.result.activityId;
  }
  async function reverse(_member: string, activityId: string, quantity: number) {
    await new PostgresLoyaltyAdjustmentCommandGateway(runtime, () => anchor, randomUUID).record({
      tenantId: tenant,
      activityId,
      kind: 'RETURN',
      sourceRef: randomUUID(),
      quantity: BigInt(quantity),
      reason: 'Fixture return',
      actorRef: 'staff-membership:' + staff.get('OWNER')!,
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
  }
  async function consent(member: string, decision: string, sequence: number, days: number) {
    await owner.query(
      `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,policy_text,collection_source,decision_sequence,recorded_at) VALUES($1,$2,$3,'EMAIL',$4,'v1','Consent','CUSTOMER_APP',$5,$6)`,
      [randomUUID(), tenant, member, decision, sequence, ago(days)],
    );
  }
  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    for (const t of [tenant, otherTenant])
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Segments',$2,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',$3,$3)`,
        [t, `${prefix}-${t}`, base],
      );
    for (const [id, t] of [
      [store, tenant],
      [store2, tenant],
      [foreignStore, otherTenant],
    ])
      await owner.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,'Store',substring($1::uuid::text,1,8),'UTC','ACTIVE','{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',1,$3,$3)`,
        [id, t, base],
      );
    for (const name of names) {
      await owner.query(
        `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,$2,$3,'ACTIVE',$3,$3)`,
        [customers[name], `${name.toLowerCase()}-${prefix}@example.test`, base],
      );
      await owner.query(
        `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
        [members[name], tenant, customers[name], base],
      );
    }
    sharedOther = randomUUID();
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
      [sharedOther, otherTenant, customers.shared, base],
    );
    for (const role of [
      'OWNER',
      'MANAGER',
      'SCOPED_MANAGER',
      'MARKETING',
      'SCOPED_MARKETING',
      'CASHIER',
      'ANALYST',
    ]) {
      const user = randomUUID(),
        id = randomUUID();
      staff.set(role, id);
      sessions.register(role, `${prefix}-${role}`);
      await owner.query(
        `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at) VALUES($1,'workos',$2,'Staff','ACTIVE',$3,$3)`,
        [user, `${prefix}-${role}`, base],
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
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'Segments','ACTIVE',$3,$3)`,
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
    for (const [id, rank, name, threshold] of [
      [bronze, 1, 'Bronze', 0],
      [gold, 2, 'Gold', 15],
    ])
      await owner.query(
        `INSERT INTO tier_definition(id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,365,'{"rewardGrants":[]}',$7,$7)`,
        [id, tenant, version, rank, name, threshold, base],
      );
    await withTenantTransaction(runtime, tenant, (c) =>
      c.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenant,
        program,
        version,
        base,
      ]),
    );
    await activity(members.recent!);
    await activity(members.recent!, store2);
    await activity(members.old40!, store, 40);
    await activity(members.onlyS2!, store2);
    await activity(members.ancient!, store, 366);
    await activity(members.boundary!, store, 365);
    await reverse(members.partial!, await activity(members.partial!), 4);
    await reverse(members.full!, await activity(members.full!), 10);
    for (const name of ['suspended', 'closed', 'shared']) await activity(members[name]!);
    await owner.query(
      `UPDATE membership SET status='SUSPENDED',suspended_at=$2,updated_at=$2 WHERE id=$1`,
      [members.suspended, ago(1)],
    );
    await owner.query(
      `UPDATE membership SET status='CLOSED',closed_at=$2,updated_at=$2 WHERE id=$1`,
      [members.closed, ago(1)],
    );
    await owner.query(
      `UPDATE customer SET status='CLOSED',closed_at=$2,updated_at=$2 WHERE id=$1`,
      [customers.closed, ago(1)],
    );
    await consent(members.recent!, 'GRANTED', 1, 1);
    await consent(members.recent!, 'DENIED', 2, 2);
    await consent(members.old40!, 'GRANTED', 1, 1);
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
    await owner.query("UPDATE loyalty_program SET status='RETIRED',updated_at=now() WHERE id=$1", [
      program,
    ]);
    await Promise.all([owner.end(), runtime.end(), worker.end()]);
  });
  it('requires Staff authentication, denies Cashier/Analyst and cross-tenant access', async () => {
    expect((await server.inject({ method: 'GET', url: route() })).statusCode).toBe(401);
    for (const role of ['CASHIER', 'ANALYST']) {
      expect((await get('/capabilities', role)).statusCode).toBe(403);
      expect((await post('/preview', { definition: definition() }, role)).statusCode).toBe(403);
    }
    expect((await get('', 'OWNER', otherTenant)).statusCode).toBe(403);
  });
  it('keeps role minimization and rejects tenant-fact predicates even through counts', async () => {
    for (const role of ['OWNER', 'MANAGER', 'SCOPED_MANAGER', 'MARKETING', 'SCOPED_MARKETING']) {
      const cap = await get('/capabilities', role);
      expect(cap.statusCode, cap.body).toBe(200);
      const crm = ['OWNER', 'MANAGER'].includes(role);
      expect(cap.json().canFilterTenantFacts).toBe(crm);
      expect(cap.json().tierDefinitions).toHaveLength(crm ? 2 : 0);
      const response = await post('/preview', { definition: definition(), limit: 1 }, role);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      const p = segmentPreviewSchema.parse(response.json());
      if (role.includes('MARKETING')) {
        expect(p.items).toEqual([]);
        expect(p.nextCursor).toBeNull();
        expect(response.body).not.toContain(members.recent);
      }
      for (const field of [
        { field: 'tier', tierDefinitionId: gold },
        { field: 'consent', values: ['UNSET'] },
      ]) {
        const r = await post('/preview', { definition: { ...definition(), rules: [field] } }, role);
        expect(r.statusCode, r.body).toBe(crm ? 200 : 403);
      }
      expect(response.body).not.toContain('@example.test');
      expect(response.body).not.toContain(customers.shared);
    }
  });
  it('deduplicates membership and separates 365-day attachment from 30-day metrics', async () => {
    expect(ids(await preview())).toEqual(
      ['recent', 'old40', 'boundary', 'partial', 'suspended', 'closed', 'shared']
        .map((x) => members[x]!)
        .sort(),
    );
    expect(
      ids(await preview(definition([{ field: 'frequency', days: 30, min: 0, max: 0 }]))),
    ).toEqual([members.old40, members.boundary].sort());
    expect(
      ids(await preview(definition([{ field: 'recency', days: 30, mode: 'NOT_WITHIN' }]))),
    ).toEqual([members.old40, members.boundary].sort());
    expect(
      ids(await preview(definition([{ field: 'frequency', days: 30, min: 2, max: 2 }], [store]))),
    ).toEqual([]);
    expect(
      ids(
        await preview(
          definition([{ field: 'frequency', days: 30, min: 2, max: 2 }], [store, store2]),
        ),
      ),
    ).toEqual([members.recent]);
    expect((await preview(definition([], null))).total).toBe(names.length);
  });
  it('rejects unauthorized scopes, including null tenant scope for restricted actors', async () => {
    for (const stores of [null, [store2], [foreignStore]])
      await expect(preview(definition([], stores), 'SCOPED_MANAGER')).rejects.toMatchObject({
        code: 'SEGMENT_SCOPE_DENIED',
      });
    await expect(preview(definition([], [foreignStore]))).rejects.toMatchObject({
      code: 'SEGMENT_SCOPE_DENIED',
    });
  });
  it('distinguishes UNSET and DENIED using decision order, and filters lifecycle/join date without PII', async () => {
    expect(
      ids(await preview(definition([{ field: 'consent', values: ['DENIED'] }], null))),
    ).toEqual([members.recent]);
    expect(
      ids(await preview(definition([{ field: 'consent', values: ['GRANTED'] }], null))),
    ).toEqual([members.old40]);
    expect((await preview(definition([{ field: 'consent', values: ['UNSET'] }], null))).total).toBe(
      names.length - 2,
    );
    const closed = await preview(definition([{ field: 'status', values: ['CLOSED'] }], null));
    expect(closed.items).toMatchObject([
      { membershipId: members.closed, customerStatus: 'CLOSED' },
    ]);
    expect(JSON.stringify(closed)).not.toContain(customers.closed);
    expect(
      (
        await preview(
          definition(
            [{ field: 'joinedAt', from: ago(10).toISOString(), to: anchor.toISOString() }],
            null,
          ),
        )
      ).total,
    ).toBe(0);
  });
  it('uses canonical tier across stores and causes no mutations', async () => {
    const snapshot = async () => {
      const tables = ['tier_assignment', 'reward_grant', 'outbox_event', 'segment'];
      const counts = [];
      for (const table of tables)
        counts.push(
          (await owner.query(`SELECT count(*) FROM ${table} WHERE tenant_id=$1`, [tenant])).rows[0],
        );
      return counts;
    };
    const before = await snapshot();
    const result = await preview(definition([{ field: 'tier', tierDefinitionId: gold }], [store]));
    expect(ids(result)).toEqual([members.recent]);
    const tier = await new PostgresTierGateway(runtime).getBusiness(
      tenant,
      members.recent!,
      anchor,
    );
    expect(tier.current?.id).toBe(gold);
    expect(tier.programVersionId).toBe(version);
    expect(tier.qualifyingUnits).toBe(20n);
    expect(await snapshot()).toEqual(before);
    const unavailable = await new PostgresSegmentRepository(runtime, () => ago(401)).preview(
      tenant,
      staff.get('OWNER')!,
      { definition: definition([{ field: 'tier', tierDefinitionId: null }], null) },
    );
    expect(unavailable).toMatchObject({
      total: null,
      totalKind: 'UNAVAILABLE',
      freshness: { status: 'UNAVAILABLE' },
    });
  });
  it('paginates deterministically and rejects criteria/actor/expired cursors', async () => {
    const d = definition([], null),
      first = await preview(d, 'OWNER', undefined, 2);
    let page = first;
    const found = [...ids(page)];
    while (page.nextCursor) {
      page = await preview(d, 'OWNER', page.nextCursor, 2);
      found.push(...ids(page));
      expect(page.windowAsOf).toBe(first.windowAsOf);
    }
    expect(found).toEqual(Object.values(members).sort());
    expect(new Set(found).size).toBe(found.length);
    await expect(preview(definition(), 'OWNER', first.nextCursor!, 2)).rejects.toMatchObject({
      code: 'SEGMENT_PREVIEW_CHANGED',
    });
    await expect(preview(d, 'MANAGER', first.nextCursor!, 2)).rejects.toMatchObject({
      code: 'SEGMENT_PREVIEW_CHANGED',
    });
    await expect(
      new PostgresSegmentRepository(runtime, () => new Date(anchor.getTime() + 16 * 60000)).preview(
        tenant,
        staff.get('OWNER')!,
        { definition: d, cursor: first.nextCursor },
      ),
    ).rejects.toMatchObject({ code: 'SEGMENT_PREVIEW_CHANGED' });
  });
  it('detects a backdated commit or changed rendered lifecycle, but ignores facts outside selected stores', async () => {
    const d = definition([{ field: 'frequency', days: 30, min: 1, max: 1 }]);
    const first = await preview(d, 'SCOPED_MANAGER', undefined, 1);
    await activity(members.none!, store2);
    await expect(preview(d, 'SCOPED_MANAGER', first.nextCursor!, 1)).resolves.toMatchObject({
      total: first.total,
    });
    await activity(members.none!, store);
    await expect(preview(d, 'SCOPED_MANAGER', first.nextCursor!, 1)).rejects.toMatchObject({
      code: 'SEGMENT_PREVIEW_CHANGED',
    });
    const all = await preview(definition([], null), 'OWNER', undefined, 1);
    await owner.query(
      "UPDATE membership SET status='SUSPENDED',suspended_at=$2,updated_at=$2 WHERE id=$1",
      [members.none, anchor],
    );
    await expect(preview(definition([], null), 'OWNER', all.nextCursor!, 1)).rejects.toMatchObject({
      code: 'SEGMENT_PREVIEW_CHANGED',
    });
  });
  it('saves atomically with ETags, exact optimistic concurrency and immutable revisions', async () => {
    const body = { name: `Saved ${prefix}`, definition: definition() };
    const created = await post('', body);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.headers.etag).toBe('"1"');
    const saved = created.json<Segment>();
    expect((await post('', body)).statusCode).toBe(409);
    const update = () =>
      server.inject({
        method: 'PUT',
        url: route('/' + saved.id),
        headers: { authorization: 'Bearer OWNER', 'if-match': '"1"' },
        payload: { ...body, name: `Changed ${prefix}` },
      });
    const results = await Promise.all([update(), update()]);
    expect(results.map((x) => x.statusCode).sort()).toEqual([200, 412]);
    const revisions = await owner.query(
      'SELECT version,staff_membership_id FROM segment_revision WHERE segment_id=$1 ORDER BY version',
      [saved.id],
    );
    expect(revisions.rows).toEqual([
      { version: 1, staff_membership_id: staff.get('OWNER') },
      { version: 2, staff_membership_id: staff.get('OWNER') },
    ]);
    await expect(
      owner.query("UPDATE segment_revision SET name='tampered' WHERE segment_id=$1", [saved.id]),
    ).rejects.toMatchObject({ code: '42501' });
    expect((await get('/' + saved.id)).headers.etag).toBe('"2"');
    expect(
      (
        await server.inject({
          method: 'PUT',
          url: route('/' + saved.id),
          headers: { authorization: 'Bearer OWNER' },
          payload: body,
        })
      ).statusCode,
    ).toBe(422);
  });
  it('normalizes ISO offsets consistently for saved definitions and preview, with invalid instants rejected', async () => {
    const value = definition(
      [{ field: 'joinedAt', from: '2026-01-01T10:00:00+0200', to: '2026-01-01T10:00Z' }],
      null,
    );
    const response = await post('', { name: `Dates ${prefix}`, definition: value });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json<Segment>().definition.rules).toEqual([
      { field: 'joinedAt', from: '2026-01-01T08:00:00.000Z', to: '2026-01-01T10:00:00.000Z' },
    ]);
    expect((await post('/preview', { definition: value })).statusCode).toBe(200);
    for (const from of ['2026-01-01T10:00:00+99:99', '0000-01-01T00:00:00Z'])
      expect(
        (
          await post('/preview', {
            definition: definition([{ field: 'joinedAt', from, to: '2026-01-01T10:00:00Z' }], null),
          })
        ).statusCode,
      ).toBe(422);
  });
  it('hides saved sensitive definitions from Marketing/restricted Managers and revalidates scope revocation', async () => {
    const saved = (
      await post('', {
        name: `Sensitive ${prefix}`,
        definition: definition([{ field: 'consent', values: ['DENIED'] }], null),
      })
    ).json<Segment>();
    for (const role of ['MARKETING', 'SCOPED_MANAGER']) {
      expect((await get('/' + saved.id, role)).statusCode).toBe(404);
      expect((await get('', role)).json<SegmentList>().items.some((x) => x.id === saved.id)).toBe(
        false,
      );
    }
    const scoped = (
      await post('', { name: `Scoped ${prefix}`, definition: definition() }, 'SCOPED_MANAGER')
    ).json<Segment>();
    const first = await preview(definition(), 'SCOPED_MANAGER', undefined, 1);
    await owner.query('DELETE FROM staff_store_scope WHERE staff_membership_id=$1', [
      staff.get('SCOPED_MANAGER'),
    ]);
    expect((await get('/' + scoped.id, 'SCOPED_MANAGER')).statusCode).toBe(404);
    await expect(
      preview(definition(), 'SCOPED_MANAGER', first.nextCursor!, 1),
    ).rejects.toMatchObject({ code: 'SEGMENT_SCOPE_DENIED' });
  });
  it('enforces FORCE RLS, private audit permissions, Customer/worker rejection and typed SQL guards', async () => {
    const rows = await owner.query(
      "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('segment','segment_revision')",
    );
    expect(rows.rows).toEqual(Array(2).fill({ relrowsecurity: true, relforcerowsecurity: true }));
    expect((await runtime.query('SELECT * FROM segment')).rows).toEqual([]);
    expect(
      (await withTenantTransaction(runtime, otherTenant, (c) => c.query('SELECT * FROM segment')))
        .rows,
    ).toEqual([]);
    await expect(runtime.query('SELECT * FROM segment_revision')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(worker.query('SELECT * FROM segment')).rejects.toMatchObject({ code: '42501' });
    await expect(
      withCustomerTenantTransaction(runtime, customers.recent!, tenant, (c) =>
        c.query('SELECT fideleo_segment_context($1,$2)', [tenant, staff.get('OWNER')]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    for (const invalid of [
      { ...definition(), rules: [{ field: 'status', values: ['ACTIVE'], sql: 'true' }] },
      { ...definition(), rules: [{ field: 'frequency', days: 30, min: 5, max: 1 }] },
      { ...definition(), rules: [{ field: 'tier' }] },
    ])
      await expect(
        withTenantTransaction(runtime, tenant, (c) =>
          c.query('SELECT * FROM fideleo_save_segment($1,$2,$3,$4,0,$5)', [
            tenant,
            staff.get('OWNER'),
            randomUUID(),
            'Invalid',
            invalid,
          ]),
        ),
      ).rejects.toMatchObject({ code: '23514' });
    expect(
      (await post('/preview', { definition: { ...definition(), sql: 'select * from customer' } }))
        .statusCode,
    ).toBe(422);
  });
  it('rejects a cursor when a later consent decision changes membership despite backdated recording', async () => {
    const d = definition([{ field: 'consent', values: ['UNSET'] }], null),
      first = await preview(d, 'OWNER', undefined, 1);
    await consent(members.shared!, 'DENIED', 1, 200);
    await expect(preview(d, 'OWNER', first.nextCursor!, 1)).rejects.toMatchObject({
      code: 'SEGMENT_PREVIEW_CHANGED',
    });
    expect(ids(await preview(d))).not.toContain(members.shared);
  });
  it('keeps saved-definition pagination bounded and filters inaccessible definitions on every page', async () => {
    const repo = new PostgresSegmentRepository(runtime);
    const ownerId = staff.get('OWNER')!;
    for (let i = 0; i < 4; i++)
      await repo.save(tenant, ownerId, {
        name: `Page ${prefix} ${i}`,
        definition: definition([], null),
      });
    const whole = await repo.list(tenant, ownerId, { limit: 50 });
    let page = await repo.list(tenant, ownerId, { limit: 2 });
    const seen = page.items.map((x) => x.id);
    while (page.nextCursor) {
      page = await repo.list(tenant, ownerId, { limit: 2, cursor: page.nextCursor });
      seen.push(...page.items.map((x) => x.id));
    }
    expect(seen).toEqual(whole.items.map((x) => x.id));
    expect(new Set(seen).size).toBe(seen.length);
    const marketing = await repo.list(tenant, staff.get('MARKETING')!, { limit: 50 });
    expect(
      marketing.items.every((x) =>
        x.definition.rules.every((r) => r.field !== 'consent' && r.field !== 'tier'),
      ),
    ).toBe(true);
  });
  it('rechecks committed authorization after waiting behind a concurrent Staff revocation', async () => {
    const blocker = await owner.connect();
    let save: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        "UPDATE staff_membership SET status='REVOKED',revoked_at=now(),updated_at=now() WHERE id=$1",
        [staff.get('MANAGER')],
      );
      save = repository
        .save(tenant, staff.get('MANAGER')!, {
          name: `Revoked ${prefix}`,
          definition: definition([], null),
        })
        .then(
          () => ({ saved: true }),
          (error) => error,
        );
      await expect
        .poll(
          async () =>
            Number(
              (
                await owner.query(
                  "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT * FROM fideleo_save_segment%'",
                )
              ).rows[0].count,
            ),
          { timeout: 5000 },
        )
        .toBeGreaterThan(0);
      await blocker.query('COMMIT');
      expect(await save).toMatchObject({ code: 'SEGMENT_SCOPE_DENIED' });
      expect(
        (
          await owner.query(
            'SELECT count(*)::integer AS count FROM segment WHERE tenant_id=$1 AND name=$2',
            [tenant, `Revoked ${prefix}`],
          )
        ).rows[0].count,
      ).toBe(0);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      if (save) await save;
      await owner.query(
        "UPDATE staff_membership SET status='ACTIVE',revoked_at=NULL,updated_at=now() WHERE id=$1",
        [staff.get('MANAGER')],
      );
    }
  });
  it('ignores stale tier assignment after the qualifying window expires without refreshing it', async () => {
    const future = new Date(anchor.getTime() + 366 * day),
      repo = new PostgresSegmentRepository(runtime, () => future);
    const assignment = (
      await owner.query(
        'SELECT tier_definition_id FROM tier_assignment WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL',
        [tenant, members.recent],
      )
    ).rows;
    expect(assignment).toEqual([{ tier_definition_id: gold }]);
    expect(
      (
        await repo.preview(tenant, staff.get('OWNER')!, {
          definition: definition([{ field: 'tier', tierDefinitionId: gold }], null),
        })
      ).total,
    ).toBe(0);
    const view = await new PostgresTierGateway(runtime).getBusiness(
      tenant,
      members.recent!,
      future,
    );
    expect(view.current?.id).toBe(bronze);
    expect(view.qualifyingUnits).toBe(0n);
    expect(
      (
        await owner.query(
          'SELECT tier_definition_id FROM tier_assignment WHERE tenant_id=$1 AND membership_id=$2 AND ends_at IS NULL',
          [tenant, members.recent],
        )
      ).rows,
    ).toEqual(assignment);
  });
  it('invalidates a page on Customer closure and never exposes original or erased identifiers after erasure', async () => {
    const d = definition([], null),
      first = await preview(d, 'OWNER', undefined, 1),
      rights = new PostgresCustomerDataRightsRepository(runtime);
    await rights.closeCustomer(customers.shared!, new Date());
    await expect(preview(d, 'OWNER', first.nextCursor!, 1)).rejects.toMatchObject({
      code: 'SEGMENT_PREVIEW_CHANGED',
    });
    await rights.requestErasure({
      id: randomUUID(),
      customerId: customers.shared!,
      requestedAt: new Date(),
    });
    expect(
      (await rights.applyErasure({ id: randomUUID(), customerId: customers.shared! }))?.status,
    ).toBe('CLOSED');
    const result = await preview(d);
    expect(result.items.find((x) => x.membershipId === members.shared)?.customerStatus).toBe(
      'CLOSED',
    );
    for (const forbidden of [
      customers.shared!,
      `shared-${prefix}@example.test`,
      'erased@example.invalid',
      sharedOther,
    ])
      expect(JSON.stringify(result)).not.toContain(forbidden);
  });
  it('uses the newly committed version if publication commits after the first reader SELECT', async () => {
    const next = randomUUID(),
      nextTier = randomUUID();
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,2,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [next, tenant, program, base],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), tenant, next, base],
    );
    await owner.query(
      `INSERT INTO tier_definition(id,tenant_id,program_version_id,rank,name,threshold,window_days,benefits,created_at,updated_at) VALUES($1,$2,$3,1,'New',15,365,'{"rewardGrants":[]}',$4,$4)`,
      [nextTier, tenant, next, base],
    );
    let published = false;
    const observed = await withTenantTransaction(runtime, tenant, async (client) => {
      const original = client.query.bind(client);
      Object.assign(client, {
        query: async (sql: string, values?: unknown[]) => {
          const result = await original(sql, values);
          if (!published) {
            await withTenantTransaction(runtime, tenant, (c) =>
              c.query('SELECT fideleo_publish_program_version($1,$2,$3,1,$4)', [
                tenant,
                program,
                next,
                anchor,
              ]),
            );
            published = true;
          }
          return result;
        },
      });
      try {
        return await readMembershipTierInTransaction(client, members.recent!, anchor);
      } finally {
        Object.assign(client, { query: original });
      }
    });
    expect(published).toBe(true);
    expect(observed.programVersionId).toBe(next);
    expect(observed.current?.id).toBe(nextTier);
    const current = await new PostgresTierGateway(runtime).getBusiness(
      tenant,
      members.recent!,
      anchor,
    );
    expect(current.programVersionId).toBe(next);
    expect(current.current?.id).toBe(nextTier);
    expect(
      ids(await preview(definition([{ field: 'tier', tierDefinitionId: nextTier }], [store]))),
    ).toContain(members.recent);
  });
});
