import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Pool } from 'pg';
import type { FastifyInstance } from 'fastify';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import {
  PostgresCampaignRepository,
  PostgresCampaignPreparationProcessor,
  PostgresSegmentRepository,
  PostgresConsentRepository,
  PostgresCustomerDataRightsRepository,
  runMigrations,
  withTenantTransaction,
} from '@fideleo/database';
import {
  campaignSchema,
  campaignPreviewSchema,
  type Campaign,
  type Segment,
  type SaveCampaign,
  type SegmentDefinition,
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
const databaseName = 'fid49_campaigns_' + randomUUID().replaceAll('-', '');
function isolatedDatabase(connectionString: string) {
  const url = new URL(connectionString);
  url.pathname = '/' + databaseName;
  return url.toString();
}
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

describe('FID-49 internal campaigns — real PostgreSQL and API, fake identity only', () => {
  // The 1,001-candidate fixture must not consume a global backfill batch in another suite.
  const admin = new Pool({ connectionString: ownerUrl }),
    owner = new Pool({ connectionString: isolatedDatabase(ownerUrl) }),
    runtime = new Pool({ connectionString: isolatedDatabase(runtimeUrl) }),
    worker = new Pool({ connectionString: isolatedDatabase(workerUrl) });
  const previousRuntimeUrl = process.env.DATABASE_URL;
  const repository = new PostgresCampaignRepository(runtime),
    segments = new PostgresSegmentRepository(runtime),
    consents = new PostgresConsentRepository(runtime),
    sessions = new FakeSessionAuthenticator();
  const tenant = randomUUID(),
    other = randomUUID(),
    store = randomUUID(),
    store2 = randomUUID(),
    staff = new Map<string, string>(),
    prefix = 'fid49-' + randomUUID();
  let server: FastifyInstance,
    close: () => Promise<void>,
    serial = 0;
  const future = () => new Date(Date.now() + 3600000).toISOString(),
    due = () => new Date(Date.now() + 7200000);
  const route = (suffix = '', t = tenant) => `/v1/tenants/${t}/campaigns${suffix}`;
  const headers = (role = 'OWNER') => ({ authorization: `Bearer ${role}` });
  const get = (suffix = '', role = 'OWNER', t = tenant) =>
    server.inject({ method: 'GET', url: route(suffix, t), headers: headers(role) });
  const post = (
    suffix: string,
    payload: unknown = {},
    role = 'OWNER',
    extra: Record<string, string> = {},
  ) =>
    server.inject({
      method: 'POST',
      url: route(suffix),
      headers: { ...headers(role), ...extra },
      payload: payload as object,
    });
  async function member(decision?: 'GRANTED' | 'DENIED') {
    const customer = randomUUID(),
      id = randomUUID(),
      at = new Date(Date.UTC(2000, 0, 1) + serial++).toISOString();
    await owner.query(
      `INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,$2,$3,'ACTIVE',$3,$3)`,
      [customer, customer + '@example.test', at],
    );
    await owner.query(
      `INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) VALUES($1,$2,$3,'ACTIVE',$4,$4)`,
      [id, tenant, customer, at],
    );
    if (decision) await consent({ customer, id }, decision);
    return { customer, id, at };
  }
  async function consent(m: { customer: string; id: string }, decision: 'GRANTED' | 'DENIED') {
    return consents.recordForCustomer({
      id: randomUUID(),
      customerId: m.customer,
      membershipId: m.id,
      channel: 'EMAIL',
      decision,
      policyVersion: 'email-marketing-v1',
      policyText: 'Fixture email consent',
      source: 'CUSTOMER_APP',
    });
  }
  async function segment(
    m: { at: string },
    rules?: SegmentDefinition['rules'],
    storeIds: string[] | null = null,
  ) {
    return segments.save(tenant, staff.get('OWNER')!, {
      name: randomUUID(),
      definition: {
        version: 1,
        storeIds,
        rules: rules ?? [{ field: 'joinedAt', from: m.at, to: m.at }],
      },
    });
  }
  const body = (s: Segment): SaveCampaign => ({
    name: 'Campagne ' + randomUUID(),
    channel: 'EMAIL',
    content: { subject: 'Bonjour', body: 'Message en texte simple.' },
    segmentId: s.id,
    segmentVersion: s.version,
    scheduledAt: future(),
  });
  async function draft(s?: Segment, role = 'OWNER') {
    const source = s ?? (await segment(await member('GRANTED'))),
      payload = body(source);
    const response = await post('', payload, role, { 'idempotency-key': randomUUID() });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    return { value: campaignSchema.parse(response.json()), payload };
  }
  async function action(c: Campaign, a: 'approve' | 'schedule' | 'pause', role = 'OWNER') {
    const response = await post(`/${c.id}/${a}`, {}, role, { 'if-match': `"${c.revision}"` });
    expect(response.statusCode, response.body).toBe(200);
    return campaignSchema.parse(response.json());
  }
  async function scheduled(s?: Segment, role = 'OWNER') {
    const d = await draft(s, role);
    return action(await action(d.value, 'approve', role), 'schedule', role);
  }
  async function prepare(c: Campaign, pool: Pool = worker) {
    return (
      await pool.query<{ done: boolean }>('SELECT fideleo_prepare_campaign($1,$2,$3) AS done', [
        tenant,
        c.id,
        due(),
      ])
    ).rows[0]!.done;
  }
  async function recipients(c: Campaign) {
    return (
      await owner.query(
        'SELECT membership_id,status FROM campaign_recipient WHERE tenant_id=$1 AND campaign_id=$2 ORDER BY membership_id',
        [tenant, c.id],
      )
    ).rows;
  }
  async function waitBlocked(pid: number) {
    for (let i = 0; i < 100; i++) {
      if (
        (await owner.query('SELECT cardinality(pg_blocking_pids($1))>0 AS blocked', [pid])).rows[0]
          .blocked
      )
        return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('Expected controlled DB lock wait');
  }
  beforeAll(async () => {
    await admin.query('CREATE DATABASE ' + databaseName);
    await runMigrations(owner, path.resolve('packages/database/migrations'));
    process.env.DATABASE_URL = isolatedDatabase(runtimeUrl);
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    for (const t of [tenant, other])
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Campaigns',$1::uuid::text,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',now(),now())`,
        [t],
      );
    for (const id of [store, store2])
      await owner.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,'Store',substring($1::uuid::text,1,8),'UTC','ACTIVE','{"monday":[],"tuesday":[],"wednesday":[],"thursday":[],"friday":[],"saturday":[],"sunday":[]}',1,now(),now())`,
        [id, tenant],
      );
    for (const role of [
      'OWNER',
      'MARKETING',
      'SCOPED_MARKETING',
      'MANAGER',
      'CASHIER',
      'ANALYST',
    ]) {
      const user = randomUUID(),
        id = randomUUID();
      staff.set(role, id);
      sessions.register(role, prefix + role);
      await owner.query(
        `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at) VALUES($1,'workos',$2,'Staff','ACTIVE',now(),now())`,
        [user, prefix + role],
      );
      await owner.query(
        `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at) VALUES($1,$2,$3,$4,'ACTIVE',$5,now(),now())`,
        [
          id,
          tenant,
          user,
          role.replace('SCOPED_', ''),
          ['OWNER', 'MANAGER', 'MARKETING'].includes(role),
        ],
      );
      if (role === 'SCOPED_MARKETING')
        await owner.query('INSERT INTO staff_store_scope VALUES($1,$2,$3,$4,now())', [
          randomUUID(),
          tenant,
          id,
          store,
        ]);
    }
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
    try {
      if (close) await close();
    } finally {
      await Promise.all([owner.end(), runtime.end(), worker.end()]);
      try {
        // pool.end() can resolve just before PostgreSQL observes the socket closing.
        // Wait for that close; forcing termination can emit a late pg Pool error in Vitest.
        let active = 0;
        for (let attempt = 0; attempt < 80; attempt++) {
          active = Number(
            (
              await admin.query('SELECT count(*) FROM pg_stat_activity WHERE datname=$1', [
                databaseName,
              ])
            ).rows[0].count,
          );
          if (active === 0) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(active).toBe(0);
        await admin.query('DROP DATABASE IF EXISTS ' + databaseName);
      } finally {
        await admin.end();
        if (previousRuntimeUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previousRuntimeUrl;
      }
    }
  });

  it('enforces unchanged role matrix, tenant isolation and sensitive session revocation', async () => {
    for (const role of ['MANAGER', 'CASHIER', 'ANALYST']) {
      expect((await get('', role)).statusCode).toBe(403);
      expect((await post('', {}, role, { 'idempotency-key': randomUUID() })).statusCode).toBe(403);
    }
    expect((await get('', 'OWNER', other)).statusCode).toBe(403);
    expect((await server.inject({ method: 'GET', url: route() })).statusCode).toBe(401);
    sessions.revokeToken('OWNER');
    expect((await post('', {}, 'OWNER', { 'idempotency-key': randomUUID() })).statusCode).toBe(401);
    sessions.restoreToken('OWNER');
  });
  it('previews plain text without campaign, recipient, approval or delivery effects', async () => {
    const s = await segment(await member('GRANTED')),
      payload = body(s);
    const before = (await owner.query('SELECT count(*) FROM campaign')).rows;
    const response = await post('/preview', payload);
    expect(response.statusCode, response.body).toBe(200);
    expect(campaignPreviewSchema.parse(response.json())).toMatchObject({
      totalCandidates: 1,
      delivery: 'NOT_CONFIGURED',
      content: payload.content,
    });
    expect((await owner.query('SELECT count(*) FROM campaign')).rows).toEqual(before);
    expect(response.body).not.toMatch(/membershipId|verifiedEmail|eligibleCount|providerRef/u);
  });
  it('creates idempotently and rejects reuse with a different payload', async () => {
    const s = await segment(await member()),
      payload = body(s),
      key = randomUUID();
    const responses = await Promise.all([
      post('', payload, 'OWNER', { 'idempotency-key': key }),
      post('', payload, 'OWNER', { 'idempotency-key': key }),
    ]);
    expect(responses.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(responses.map((r) => r.json().id)).toEqual([key, key]);
    expect(
      (await post('', { ...payload, name: 'Changed' }, 'OWNER', { 'idempotency-key': key }))
        .statusCode,
    ).toBe(409);
  });
  it('rejects unapproved scheduling and requires a valid future approved date', async () => {
    const { value, payload } = await draft();
    expect(
      (await post(`/${value.id}/schedule`, {}, 'OWNER', { 'if-match': `"${value.revision}"` }))
        .statusCode,
    ).toBe(409);
    const changed = await repository.save(tenant, staff.get('OWNER')!, value.id, value.revision, {
      ...payload,
      scheduledAt: null,
    });
    await expect(
      repository.approve(tenant, staff.get('OWNER')!, changed.id, changed.revision),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_STATE_CONFLICT' });
    expect(await prepare(changed)).toBe(false);
  });
  it('freezes once, ignores new candidates and prepares once with two workers/restarts', async () => {
    const m = await member('GRANTED'),
      s = await segment(m, []),
      c = await scheduled(s);
    const ids = (await recipients(c)).map((r) => r.membership_id);
    const late = await member('GRANTED');
    const results = await Promise.all([prepare(c), prepare(c)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await recipients(c)).map((r) => r.membership_id)).toEqual(ids);
    expect(ids).not.toContain(late.id);
    expect(await prepare(c)).toBe(false);
    expect((await get('/' + c.id)).json()).toMatchObject({
      status: 'PREPARED',
      delivery: 'NOT_CONFIGURED',
    });
    expect(
      (
        await owner.query(
          "SELECT count(*)::int n FROM campaign_audit WHERE campaign_id=$1 AND kind='PREPARED'",
          [c.id],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  // Reuse the same SQL principal via the pool; restart behavior is persisted, not process-local state.
  it('invalidates approval/audience/schedule on edit and detects concurrent stale revisions', async () => {
    const c = await scheduled(),
      s = await segments.get(tenant, staff.get('OWNER')!, c.segmentId),
      payload = { ...body(s), content: { subject: 'New content', body: 'Updated' } };
    const outcomes = await Promise.allSettled([
      repository.save(tenant, staff.get('OWNER')!, c.id, c.revision, payload),
      repository.save(tenant, staff.get('OWNER')!, c.id, c.revision, payload),
    ]);
    expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'CAMPAIGN_VERSION_CONFLICT' },
    });
    const current = await repository.get(tenant, staff.get('OWNER')!, c.id);
    expect(current).toMatchObject({
      status: 'DRAFT',
      version: 2,
      approvedAt: null,
      audienceCount: null,
    });
    expect(await recipients(c)).toEqual([]);
    expect(await prepare(c)).toBe(false);
    expect(
      (
        await owner.query('SELECT count(*)::int n FROM campaign_version WHERE campaign_id=$1', [
          c.id,
        ])
      ).rows[0].n,
    ).toBe(2);
  });
  it('pauses and requires fresh approval before a new schedule', async () => {
    const c = await scheduled(),
      paused = await action(c, 'pause');
    expect(paused.status).toBe('PAUSED');
    expect(await recipients(c)).toEqual([]);
    expect(await prepare(c)).toBe(false);
    expect(
      (await post(`/${c.id}/schedule`, {}, 'OWNER', { 'if-match': `"${paused.revision}"` }))
        .statusCode,
    ).toBe(409);
    expect((await action(paused, 'approve')).status).toBe('APPROVED');
  });
  it('rejects a changed segment until a new draft pins its version', async () => {
    const m = await member(),
      s = await segment(m),
      d = await draft(s);
    await segments.save(
      tenant,
      staff.get('OWNER')!,
      { name: s.name, definition: s.definition },
      s.id,
      s.version,
    );
    await expect(
      repository.approve(tenant, staff.get('OWNER')!, d.value.id, d.value.revision),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_SOURCE_CHANGED' });
    expect(await recipients(d.value)).toEqual([]);
  });
  it('rejects oversized frozen audiences atomically', async () => {
    const m = await member(),
      s = await segment(m, []),
      d = await draft(s);
    const stamp = '1999-01-01T00:00:00Z';
    await owner.query(
      `WITH generated AS (SELECT gen_random_uuid() AS id FROM generate_series(1,1001)),customers AS (INSERT INTO customer(id,provider,subject,verified_email,email_verified_at,status,created_at,updated_at) SELECT id,'workos',id::text,id::text||'@example.test',$1,'ACTIVE',$1,$1 FROM generated RETURNING id) INSERT INTO membership(id,tenant_id,customer_id,status,created_at,updated_at) SELECT gen_random_uuid(),$2,id,'ACTIVE',$1,$1 FROM customers`,
      [stamp, tenant],
    );
    await expect(
      repository.approve(tenant, staff.get('OWNER')!, d.value.id, d.value.revision),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_AUDIENCE_LIMIT' });
    expect(await recipients(d.value)).toEqual([]);
    expect((await repository.get(tenant, staff.get('OWNER')!, d.value.id)).status).toBe('DRAFT');
  });
  it('keeps Marketing outcomes identical for one candidate regardless of consent', async () => {
    const granted = await member('GRANTED'),
      denied = await member('DENIED');
    for (const m of [granted, denied]) {
      const c = await scheduled(await segment(m), 'MARKETING');
      expect(c.audienceCount).toBe(1);
      expect(await prepare(c)).toBe(true);
      const response = await get('/' + c.id, 'MARKETING');
      expect(response.json()).toMatchObject({
        status: 'PREPARED',
        audienceCount: 1,
        delivery: 'NOT_CONFIGURED',
      });
      expect(response.body).not.toContain(m.id);
      expect(response.body).not.toContain(m.customer);
      expect(response.body).not.toMatch(/eligible|excluded|consentDecision|@example/u);
      expect((await recipients(c))[0].status).toBe(m === granted ? 'PREPARED' : 'EXCLUDED');
    }
  });
  it('hides Owner tier/consent definitions from Marketing, including previews and updates', async () => {
    const s = await segment(await member(), [{ field: 'consent', values: ['GRANTED'] }]),
      d = await draft(s);
    expect((await get('/' + d.value.id, 'MARKETING')).statusCode).toBe(404);
    expect((await post('/preview', d.payload, 'MARKETING')).statusCode).toBe(404);
    expect(
      (
        await post(`/${d.value.id}/approve`, {}, 'MARKETING', {
          'if-match': `"${d.value.revision}"`,
        })
      ).statusCode,
    ).toBe(404);
    expect((await get('', 'MARKETING')).body).not.toContain(d.value.id);
    expect(
      (await post('', d.payload, 'SCOPED_MARKETING', { 'idempotency-key': randomUUID() }))
        .statusCode,
    ).toBe(404);
  });
  it('enforces explicit store scopes and pauses on scope revocation', async () => {
    const m = await member(),
      outside = await segment(m, [], [store2]);
    expect(
      (await post('', body(outside), 'SCOPED_MARKETING', { 'idempotency-key': randomUUID() }))
        .statusCode,
    ).toBe(404);
    const inside = await segment(m, [], [store]),
      c = await scheduled(inside, 'SCOPED_MARKETING');
    await owner.query(
      'DELETE FROM staff_store_scope WHERE tenant_id=$1 AND staff_membership_id=$2',
      [tenant, staff.get('SCOPED_MARKETING')],
    );
    expect(await prepare(c)).toBe(false);
    expect((await repository.get(tenant, staff.get('OWNER')!, c.id)).status).toBe('PAUSED');
    await owner.query('INSERT INTO staff_store_scope VALUES($1,$2,$3,$4,now())', [
      randomUUID(),
      tenant,
      staff.get('SCOPED_MARKETING'),
      store,
    ]);
  });
  it('excludes a consent withdrawn after scheduling', async () => {
    const m = await member('GRANTED'),
      c = await scheduled(await segment(m));
    await consent(m, 'DENIED');
    expect(await prepare(c)).toBe(true);
    expect(await recipients(c)).toEqual([{ membership_id: m.id, status: 'EXCLUDED' }]);
  });
  it('reads a withdrawal committed while the worker waits for the Membership lock', async () => {
    const m = await member('GRANTED'),
      c = await scheduled(await segment(m)),
      blocker = await owner.connect(),
      runner = await worker.connect();
    let operation: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM customer WHERE id=$1 FOR SHARE', [m.customer]);
      await blocker.query('SELECT id FROM membership WHERE id=$1 FOR UPDATE', [m.id]);
      await blocker.query(
        `INSERT INTO consent_decision(id,tenant_id,membership_id,channel,decision,policy_version,policy_text,collection_source,decision_sequence) VALUES($1,$2,$3,'EMAIL','DENIED','email-marketing-v1','Withdrawn','CUSTOMER_APP',2)`,
        [randomUUID(), tenant, m.id],
      );
      const pid = (await runner.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      operation = runner.query('SELECT fideleo_prepare_campaign($1,$2,$3)', [tenant, c.id, due()]);
      await waitBlocked(pid);
      await blocker.query('COMMIT');
      await operation;
      expect(await recipients(c)).toEqual([{ membership_id: m.id, status: 'EXCLUDED' }]);
    } finally {
      await blocker.query('ROLLBACK');
      if (operation) await operation;
      blocker.release();
      runner.release();
    }
  });
  it('forbids preparation in a stale repeatable-read transaction', async () => {
    const c = await scheduled(),
      client = await worker.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await expect(
        client.query('SELECT fideleo_prepare_campaign($1,$2,$3)', [tenant, c.id, due()]),
      ).rejects.toMatchObject({ code: 'P4901' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
  it('retires audience on closure and never rebuilds erased IDs on a new approval', async () => {
    const m = await member('GRANTED'),
      s = await segment(m),
      c = await scheduled(s);
    await new PostgresCustomerDataRightsRepository(runtime).closeCustomer(m.customer, new Date());
    expect(await recipients(c)).toEqual([]);
    expect(await prepare(c)).toBe(true);
    const second = await draft(s);
    const approved = await action(second.value, 'approve');
    expect(await recipients(approved)).toEqual([]);
  });
  it('does not insert an audience closed between selection and persistence', async () => {
    const m = await member('GRANTED'),
      d = await draft(await segment(m)),
      gate = pauseBefore(runtime, 'SELECT * FROM fideleo_approve_campaign');
    const attempt = new PostgresCampaignRepository(gate.pool).approve(
      tenant,
      staff.get('OWNER')!,
      d.value.id,
      d.value.revision,
    );
    const result = attempt.catch((error) => error);
    await gate.entered;
    try {
      await new PostgresCustomerDataRightsRepository(runtime).closeCustomer(m.customer, new Date());
    } finally {
      gate.resume();
    }
    expect(await result).toMatchObject({ code: 'CAMPAIGN_STATE_CONFLICT' });
    expect(await recipients(d.value)).toEqual([]);
  });
  it('rolls back all preparation on an interrupted transaction and resumes exactly once', async () => {
    const c = await scheduled(),
      client = await worker.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT fideleo_prepare_campaign($1,$2,$3)', [tenant, c.id, due()]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect((await get('/' + c.id)).json().status).toBe('SCHEDULED');
    expect((await recipients(c))[0].status).toBe('FROZEN');
    await new PostgresCampaignPreparationProcessor(worker).processDue(due());
    expect((await get('/' + c.id)).json().status).toBe('PREPARED');
    expect(await prepare(c)).toBe(false);
  });
  it('a delayed worker cannot start a version edited after due discovery', async () => {
    const c = await scheduled(),
      gate = pauseBefore(worker, 'SELECT fideleo_prepare_campaign');
    const attempt = new PostgresCampaignPreparationProcessor(gate.pool).processDue(due());
    await gate.entered;
    try {
      await repository.save(tenant, staff.get('OWNER')!, c.id, c.revision, {
        ...body(await segments.get(tenant, staff.get('OWNER')!, c.segmentId)),
        name: 'Edited during discovery',
      });
    } finally {
      gate.resume();
    }
    await attempt;
    expect((await get('/' + c.id)).json()).toMatchObject({ status: 'DRAFT', version: 2 });
    expect(await recipients(c)).toEqual([]);
  });
  it('pauses when the approving role is revoked after scheduling', async () => {
    const c = await scheduled(undefined, 'MARKETING');
    await owner.query(
      "UPDATE staff_membership SET status='REVOKED',revoked_at=now(),updated_at=now() WHERE id=$1",
      [staff.get('MARKETING')],
    );
    try {
      expect(await prepare(c)).toBe(false);
      expect((await get('/' + c.id)).json().status).toBe('PAUSED');
      expect(await recipients(c)).toEqual([]);
    } finally {
      await owner.query(
        "UPDATE staff_membership SET status='ACTIVE',revoked_at=NULL,updated_at=now() WHERE id=$1",
        [staff.get('MARKETING')],
      );
    }
  });
  it('keeps raw campaign tables private and limits worker capability to internal preparation', async () => {
    for (const table of ['campaign', 'campaign_version', 'campaign_recipient', 'campaign_audit']) {
      await expect(runtime.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
      await expect(worker.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({ code: '42501' });
      expect(
        (
          await owner.query(
            'SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname=$1',
            [table],
          )
        ).rows[0],
      ).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
    const c = await scheduled();
    await expect(
      runtime.query('SELECT fideleo_prepare_campaign($1,$2,$3)', [tenant, c.id, due()]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTenantTransaction(runtime, other, (client) =>
        client.query('SELECT * FROM fideleo_campaign_read($1,$2,$3,NULL,1)', [
          tenant,
          staff.get('OWNER'),
          c.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      owner.query('UPDATE campaign_version SET name=$1 WHERE campaign_id=$2', ['tamper', c.id]),
    ).rejects.toBeDefined();
  });
  it('rejects arbitrary actions, external recipients, unsupported channel and stale/missing ETags', async () => {
    const d = await draft();
    for (const payload of [
      { ...d.payload, channel: 'SMS' },
      { ...d.payload, recipientEmail: 'external@example.test' },
      { ...d.payload, provider: 'test' },
    ])
      expect(
        (await post('', payload, 'OWNER', { 'idempotency-key': randomUUID() })).statusCode,
      ).toBe(422);
    expect((await post(`/${d.value.id}/send`, {}, 'OWNER', { 'if-match': '"1"' })).statusCode).toBe(
      404,
    );
    expect((await post(`/${d.value.id}/approve`, {})).statusCode).toBe(422);
    expect(
      (await post(`/${d.value.id}/approve`, { send: true }, 'OWNER', { 'if-match': '"1"' }))
        .statusCode,
    ).toBe(422);
  });
  it('refuses missing tier sources in preview and approval, after retirement of a previously available program', async () => {
    const m = await member(),
      source = await segment(m, [
        { field: 'joinedAt', from: m.at, to: m.at },
        { field: 'tier', tierDefinitionId: null },
      ]),
      d = await draft(source);
    expect((await post('/preview', d.payload)).statusCode).toBe(503);
    await expect(
      repository.approve(tenant, staff.get('OWNER')!, d.value.id, d.value.revision),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_UNAVAILABLE' });
    const program = randomUUID(),
      version = randomUUID(),
      past = new Date(Date.now() - 60000);
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'Tier source','ACTIVE',$3,$3)`,
      [program, tenant, past],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',$4,$4,$4)`,
      [version, tenant, program, past],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',$4,$4)`,
      [randomUUID(), tenant, version, past],
    );
    await withTenantTransaction(runtime, tenant, (client) =>
      client.query('SELECT fideleo_publish_program_version($1,$2,$3,0,$4)', [
        tenant,
        program,
        version,
        past,
      ]),
    );
    expect((await post('/preview', d.payload)).statusCode).toBe(200);
    await owner.query("UPDATE loyalty_program SET status='RETIRED',updated_at=now() WHERE id=$1", [
      program,
    ]);
    await expect(
      repository.approve(tenant, staff.get('OWNER')!, d.value.id, d.value.revision),
    ).rejects.toMatchObject({ code: 'CAMPAIGN_UNAVAILABLE' });
    expect((await post('/preview', d.payload)).statusCode).toBe(503);
    expect(await recipients(d.value)).toEqual([]);
  });
  it('changes accessContext on role/store changes despite retaining campaign permission', async () => {
    const before = await repository.list(tenant, staff.get('OWNER')!, {});
    await owner.query("UPDATE staff_membership SET role='MARKETING',updated_at=now() WHERE id=$1", [
      staff.get('OWNER'),
    ]);
    try {
      expect((await repository.list(tenant, staff.get('OWNER')!, {})).accessContext).not.toBe(
        before.accessContext,
      );
    } finally {
      await owner.query("UPDATE staff_membership SET role='OWNER',updated_at=now() WHERE id=$1", [
        staff.get('OWNER'),
      ]);
    }
    const scopedBefore = await repository.list(tenant, staff.get('SCOPED_MARKETING')!, {});
    await owner.query('INSERT INTO staff_store_scope VALUES($1,$2,$3,$4,now())', [
      randomUUID(),
      tenant,
      staff.get('SCOPED_MARKETING'),
      store2,
    ]);
    const scopedWider = await repository.list(tenant, staff.get('SCOPED_MARKETING')!, {});
    await owner.query(
      'DELETE FROM staff_store_scope WHERE tenant_id=$1 AND staff_membership_id=$2 AND store_id=$3',
      [tenant, staff.get('SCOPED_MARKETING'), store2],
    );
    expect((await repository.list(tenant, staff.get('SCOPED_MARKETING')!, {})).accessContext).toBe(
      scopedBefore.accessContext,
    );
    expect(scopedWider.accessContext).not.toBe(scopedBefore.accessContext);
  });
  it('erasure purges recipient identifiers and later approval cannot reconstruct them', async () => {
    const m = await member('GRANTED'),
      source = await segment(m),
      c = await scheduled(source),
      rights = new PostgresCustomerDataRightsRepository(runtime);
    await rights.requestErasure({
      id: randomUUID(),
      customerId: m.customer,
      requestedAt: new Date(),
    });
    await rights.applyErasure({ id: randomUUID(), customerId: m.customer });
    expect(await recipients(c)).toEqual([]);
    const d = await draft(source);
    await action(d.value, 'approve');
    expect(await recipients(d.value)).toEqual([]);
    expect((await get('/' + c.id)).body).not.toMatch(/@example|erased\+/u);
  });
  it('completes internal preparation while every external fetch is forbidden', async () => {
    const transport = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('External delivery forbidden'));
    try {
      const c = await scheduled();
      expect(await prepare(c)).toBe(true);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      transport.mockRestore();
    }
  });
});
