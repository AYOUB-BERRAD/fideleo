import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest';
import { PostgresPublicDirectoryRepository, withTenantTransaction } from '@fideleo/database';
import { publicDirectoryPageSchema, publicStoreSchema } from '@fideleo/contracts';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { createApiApplication } from './app';
const ownerUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const hours = Object.fromEntries(
  ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [
    day,
    [],
  ]),
);
const publication = {
  published: true,
  category: 'RETAIL',
  city: 'Rabat',
  address: '12 rue publique',
  benefits: 'Programme de fidélité du magasin',
  latitude: 34.02,
  longitude: -6.83,
  visibility: 'ALWAYS',
};
describe('FID-73 public directory with real PostgreSQL', () => {
  const owner = new Pool({ connectionString: ownerUrl }),
    runtime = new Pool({ connectionString: runtimeUrl });
  const repository = new PostgresPublicDirectoryRepository(runtime),
    sessions = new FakeSessionAuthenticator();
  let server: FastifyInstance,
    close: () => Promise<void>,
    tenant: string,
    other: string,
    store: string,
    store2: string,
    foreignStore: string,
    staff: string,
    user: string,
    program: string,
    version: string;
  const actors = new Map<string, string>();
  const auth = (role = 'OWNER') => ({ authorization: `Bearer ${role}` });
  const route = (id = tenant) => `/v1/tenants/${id}/directory`;
  const search = (payload: object = { tenantId: tenant }) =>
    server.inject({ method: 'POST', url: '/v1/public/directory/search', payload });
  const saveTenant = (published = true, v = 0) =>
    server.inject({
      method: 'PUT',
      url: route(),
      headers: auth(),
      payload: { published, version: v },
    });
  const saveStore = (id = store, details = publication, v = 0) =>
    server.inject({
      method: 'PUT',
      url: route() + `/stores/${id}`,
      headers: auth(),
      payload: { version: v, publication: details },
    });
  async function publish() {
    expect((await saveTenant()).statusCode).toBe(200);
    expect((await saveStore()).statusCode).toBe(200);
  }
  beforeAll(async () => {
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    process.env.DATABASE_URL ??= runtimeUrl;
    const app = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await app.init();
    server = app.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    close = () => app.close();
  });
  beforeEach(async () => {
    [tenant, other, store, store2, foreignStore, staff, user, program, version] = Array.from(
      { length: 9 },
      () => randomUUID(),
    ) as [string, string, string, string, string, string, string, string, string];
    for (const id of [tenant, other])
      await owner.query(
        `INSERT INTO tenant(id,name,slug,status,locale,brand_config,created_at,updated_at) VALUES($1,'Enseigne publique',$1::uuid::text,'ACTIVE','fr-FR','{"primaryColor":"#123ABC"}',now(),now())`,
        [id],
      );
    for (const [id, t] of [
      [store, tenant],
      [store2, tenant],
      [foreignStore, other],
    ])
      await owner.query(
        `INSERT INTO store(id,tenant_id,name,code,timezone,status,hours,version,created_at,updated_at) VALUES($1,$2,'Magasin public',substring($1::uuid::text,1,8),'UTC','ACTIVE',$3,1,now(),now())`,
        [id, t, hours],
      );
    for (const role of ['OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST']) {
      const u = role === 'OWNER' ? user : randomUUID(),
        s = role === 'OWNER' ? staff : randomUUID();
      actors.set(role, s);
      sessions.register(role, u);
      await owner.query(
        `INSERT INTO staff_user(id,provider,subject,display_name,status,created_at,updated_at) VALUES($1,'workos',$1::uuid::text,'Private staff','ACTIVE',now(),now())`,
        [u],
      );
      await owner.query(
        `INSERT INTO staff_membership(id,tenant_id,staff_user_id,role,status,all_stores,created_at,updated_at) VALUES($1,$2,$3,$4,'ACTIVE',$5,now(),now())`,
        [s, tenant, u, role, ['OWNER', 'MANAGER', 'MARKETING'].includes(role)],
      );
    }
    await owner.query(
      `INSERT INTO loyalty_program(id,tenant_id,name,status,created_at,updated_at) VALUES($1,$2,'Programme public','ACTIVE',now(),now())`,
      [program, tenant],
    );
    await owner.query(
      `INSERT INTO program_version(id,tenant_id,program_id,version,mode,status,timezone,effective_from,created_at,updated_at) VALUES($1,$2,$3,1,'POINTS','DRAFT','UTC',now()-interval '1 day',now(),now())`,
      [version, tenant, program],
    );
    await owner.query(
      `INSERT INTO earning_rule(id,tenant_id,program_version_id,priority,trigger,config,created_at,updated_at) VALUES($1,$2,$3,1,'QUALIFYING_ACTIVITY','{"type":"FIXED_POINTS","units":10}',now(),now())`,
      [randomUUID(), tenant, version],
    );
    await withTenantTransaction(runtime, tenant, (c) =>
      c.query('SELECT fideleo_publish_program_version($1,$2,$3,0,statement_timestamp())', [
        tenant,
        program,
        version,
      ]),
    );
  });
  afterAll(async () => {
    if (close) await close();
    await Promise.all([owner.end(), runtime.end()]);
  });
  it('defaults private; requires both opt-ins and returns only the exact public schema without authentication', async () => {
    const initial = await server.inject({ method: 'GET', url: route(), headers: auth() });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ published: false, version: 0 });
    expect((await search()).json().items).toEqual([]);
    expect((await saveStore()).statusCode).toBe(200);
    expect((await search()).json().items).toEqual([]);
    expect((await saveTenant()).statusCode).toBe(200);
    const response = await search();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const page = publicDirectoryPageSchema.parse(response.json());
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
    expect(Date.now() - Date.parse(page.asOf)).toBeLessThan(5000);
    expect(page.items[0]).toMatchObject({
      id: store,
      tenantId: tenant,
      isOpen: false,
      program: { id: program, version: 1, mode: 'POINTS' },
    });
    expect(Object.keys(page.items[0]!).sort()).toEqual(
      [
        'id',
        'tenantId',
        'tenantName',
        'name',
        'category',
        'city',
        'address',
        'benefits',
        'latitude',
        'longitude',
        'timezone',
        'hours',
        'isOpen',
        'distanceKm',
        'program',
      ].sort(),
    );
    expect(response.body).not.toContain('Private staff');
    expect(response.body).not.toContain('FIXED_POINTS');
    const detail = await server.inject({
      method: 'GET',
      url: `/v1/public/directory/stores/${store}`,
    });
    expect(publicStoreSchema.parse(detail.json())).toEqual(page.items[0]);
    expect(detail.headers['cache-control']).toBe('no-store');
  });
  it('requires active Owner and authenticated session; other roles cannot configure or cross tenants', async () => {
    expect((await server.inject({ method: 'GET', url: route() })).statusCode).toBe(401);
    for (const role of ['MANAGER', 'CASHIER', 'MARKETING', 'ANALYST']) {
      expect(
        (await server.inject({ method: 'GET', url: route(), headers: auth(role) })).statusCode,
      ).toBe(403);
      expect(
        (
          await server.inject({
            method: 'PUT',
            url: route(),
            headers: auth(role),
            payload: { published: true, version: 0 },
          })
        ).statusCode,
      ).toBe(403);
      await expect(repository.settings(tenant, actors.get(role)!)).rejects.toMatchObject({
        code: 'DIRECTORY_ACCESS_DENIED',
      });
    }
    expect(
      (await server.inject({ method: 'GET', url: route(other), headers: auth() })).statusCode,
    ).toBe(403);
    expect((await saveStore(foreignStore)).statusCode).toBe(404);
    sessions.revokeToken('OWNER');
    expect((await saveTenant()).statusCode).toBe(401);
    sessions.restoreToken('OWNER');
    await owner.query("UPDATE staff_membership SET status='SUSPENDED' WHERE id=$1", [staff]);
    expect((await saveTenant()).statusCode).toBe(403);
    await expect(repository.saveTenant(tenant, staff, 0, true, randomUUID())).rejects.toMatchObject(
      { code: 'DIRECTORY_ACCESS_DENIED' },
    );
  });
  it('rechecks disabled staff user at SQL boundary', async () => {
    await owner.query("UPDATE staff_user SET status='REVOKED' WHERE id=$1", [user]);
    await expect(repository.settings(tenant, staff)).rejects.toMatchObject({
      code: 'DIRECTORY_ACCESS_DENIED',
    });
  });
  it('withdraws tenant/store opt-ins and suspension immediately from search and detail', async () => {
    await publish();
    for (const table of ['store', 'tenant']) {
      const id = table === 'store' ? store : tenant;
      await owner.query(`UPDATE ${table} SET status='SUSPENDED', suspended_at=now() WHERE id=$1`, [
        id,
      ]);
      expect((await search()).json().items).toEqual([]);
      expect(
        (await server.inject({ method: 'GET', url: `/v1/public/directory/stores/${store}` }))
          .statusCode,
      ).toBe(404);
      await owner.query(`UPDATE ${table} SET status='ACTIVE', suspended_at=NULL WHERE id=$1`, [id]);
    }
    expect((await saveStore(store, { ...publication, published: false }, 1)).statusCode).toBe(200);
    expect((await search()).json().items).toEqual([]);
    expect((await saveStore(store, publication, 2)).statusCode).toBe(200);
    expect((await saveTenant(false, 1)).statusCode).toBe(200);
    expect((await search()).json().items).toEqual([]);
  });
  it('honors OPEN_ONLY versus ALWAYS using canonical current store hours', async () => {
    await publish();
    expect(
      (await saveStore(store, { ...publication, visibility: 'OPEN_ONLY' }, 1)).statusCode,
    ).toBe(200);
    expect((await search()).json().items).toEqual([]);
    const open = Object.fromEntries(
      Object.keys(hours).map((day) => [day, [{ opensAt: '00:00', closesAt: '23:59' }]]),
    );
    await owner.query('UPDATE store SET hours=$2 WHERE id=$1', [store, open]);
    expect((await search()).json().items[0]).toMatchObject({ isOpen: true });
  });
  it('does not expose a draft/future program or a program no longer active', async () => {
    await publish();
    await owner.query("UPDATE loyalty_program SET status='RETIRED' WHERE id=$1", [program]);
    expect((await search()).json().items).toEqual([]);
    await owner.query("UPDATE loyalty_program SET status='ACTIVE' WHERE id=$1", [program]);
    // Read at a future effective date in a rolled-back fixture; production versions remain immutable.
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE program_version DISABLE TRIGGER USER');
      await c.query(
        "UPDATE program_version SET effective_from=now()+interval '1 day' WHERE id=$1",
        [version],
      );
      await c.query("SELECT set_config('app.tenant_id','',true)");
      expect(
        (
          await c.query(
            "SELECT * FROM fideleo_public_directory('','',NULL,$1,NULL,NULL,NULL,false,NULL,NULL,NULL,20)",
            [tenant],
          )
        ).rows,
      ).toEqual([]);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
  it('filters manually and requires explicit location consent with bounded coordinates', async () => {
    await publish();
    expect(
      (
        await search({ tenantId: tenant, city: 'rAbAt', category: 'RETAIL', query: 'PUBLIQUE' })
      ).json().items,
    ).toHaveLength(1);
    expect((await search({ tenantId: tenant, city: 'Casablanca' })).json().items).toEqual([]);
    const nearby = { latitude: 34.02, longitude: -6.83, radiusKm: 1, consent: true };
    expect((await search({ tenantId: tenant, nearby })).json().items[0].distanceKm).toBe(0);
    expect(
      (await search({ tenantId: tenant, nearby: { ...nearby, latitude: 0 } })).json().items,
    ).toEqual([]);
    for (const bad of [
      { ...nearby, consent: false },
      { ...nearby, consent: undefined },
      { ...nearby, latitude: 91 },
      { ...nearby, radiusKm: 201 },
    ])
      expect((await search({ nearby: bad })).statusCode).toBe(422);
    expect((await search({ customerId: randomUUID() })).statusCode).toBe(422);
  });
  it('paginates deterministically, binds cursor to criteria and rechecks publication between pages', async () => {
    await publish();
    expect((await saveStore(store2)).statusCode).toBe(200);
    const first = (await search({ tenantId: tenant, limit: 1 })).json();
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTypeOf('string');
    expect(
      (await search({ tenantId: tenant, city: 'other', cursor: first.nextCursor })).statusCode,
    ).toBe(422);
    const second = (await search({ tenantId: tenant, limit: 1, cursor: first.nextCursor })).json();
    expect(second.nextCursor).toBeNull();
    expect([first.items[0].id, second.items[0].id]).toEqual([store, store2].sort());
    expect(
      (await saveStore(second.items[0].id, { ...publication, published: false }, 1)).statusCode,
    ).toBe(200);
    expect(
      (await search({ tenantId: tenant, limit: 1, cursor: first.nextCursor })).json().items,
    ).toEqual([]);
  });
  it('serializes concurrent configuration and audits only accepted changes, atomically', async () => {
    const results = await Promise.all([saveTenant(), saveTenant()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 412]);
    expect(
      (
        await owner.query(
          'SELECT count(*)::int n FROM directory_publication_audit WHERE tenant_id=$1',
          [tenant],
        )
      ).rows[0].n,
    ).toBe(1);
    await expect(
      withTenantTransaction(runtime, tenant, async (c) => {
        await c.query('SELECT fideleo_save_directory_store($1,$2,$3,0,$4,$5)', [
          tenant,
          staff,
          store,
          publication,
          randomUUID(),
        ]);
        throw Error('rollback fixture');
      }),
    ).rejects.toThrow('rollback fixture');
    expect(
      (
        await owner.query(
          'SELECT count(*)::int n FROM directory_store_publication WHERE tenant_id=$1',
          [tenant],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (
        await owner.query(
          'SELECT count(*)::int n FROM directory_publication_audit WHERE tenant_id=$1',
          [tenant],
        )
      ).rows[0].n,
    ).toBe(1);
    expect((await saveStore()).statusCode).toBe(200);
    const audit = (
      await owner.query('SELECT * FROM directory_publication_audit WHERE tenant_id=$1', [tenant])
    ).rows;
    expect(JSON.stringify(audit)).not.toContain(publication.address);
    expect(JSON.stringify(audit)).not.toContain(publication.benefits);
    await expect(
      owner.query('UPDATE directory_publication_audit SET version=99 WHERE tenant_id=$1', [tenant]),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('denies raw tables, worker execution, foreign owner and Customer contexts', async () => {
    for (const table of [
      'directory_tenant_publication',
      'directory_store_publication',
      'directory_publication_audit',
    ])
      await expect(runtime.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    const security = (
      await owner.query(
        "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname LIKE 'directory_%' AND relkind='r'",
      )
    ).rows;
    expect(security).toHaveLength(3);
    expect(security.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
    await expect(repository.settings(other, staff)).rejects.toMatchObject({
      code: 'DIRECTORY_ACCESS_DENIED',
    });
    await expect(
      withTenantTransaction(runtime, tenant, async (c) => {
        await c.query("SELECT set_config('app.customer_id',$1,true)", [randomUUID()]);
        await c.query('SELECT fideleo_directory_settings($1,$2)', [tenant, staff]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE fideleo_worker');
      await expect(
        c.query(
          "SELECT * FROM fideleo_public_directory('','',NULL,NULL,NULL,NULL,NULL,false,NULL,NULL,NULL,20)",
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
  it.each(['+01:00', '+01', '+0100', 'Europe/Paris', 'UTC', 'GMT', '-05:00'])(
    'evaluates %s with ISO direction, DST and half-open boundaries',
    async (zone) => {
      const localHours = { ...hours, monday: [{ opensAt: '12:30', closesAt: '13:30' }] };
      const instant =
        zone === '-05:00'
          ? '2026-01-05T18:00Z'
          : zone === 'UTC' || zone === 'GMT'
            ? '2026-01-05T13:00Z'
            : zone === 'Europe/Paris'
              ? '2026-07-06T11:00Z'
              : '2026-01-05T12:00Z';
      expect(
        (
          await owner.query('SELECT fideleo_directory_is_open($1,$2,$3) value', [
            localHours,
            zone,
            instant,
          ])
        ).rows[0].value,
      ).toBe(true);
      expect(
        (
          await owner.query('SELECT fideleo_directory_is_open($1,$2,$3) value', [
            localHours,
            '+01:00',
            '2026-01-05T12:30Z',
          ])
        ).rows[0].value,
      ).toBe(false);
    },
  );
});
