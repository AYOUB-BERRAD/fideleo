import { randomUUID } from 'node:crypto';
import { businessAnalyticsResponseSchema } from '@fideleo/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid87-api-${randomUUID().slice(0, 8)}`;
const hours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());
}

describe('business results API (FID-87)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const owner = { authorization: 'Bearer results-owner' };
  const stranger = { authorization: 'Bearer results-stranger' };
  const manager = { authorization: 'Bearer results-manager' };
  const managerUser = randomUUID();
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantId = '';
  let storeId = '';
  let secondStoreId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('results-owner', `${testPrefix}-owner`, 'Results owner');
    sessions.register('results-stranger', `${testPrefix}-stranger`, 'Stranger');
    sessions.register('results-manager', `${testPrefix}-manager`, 'Store manager');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();

    const tenant = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: owner,
      payload: {
        name: 'Café Résultats',
        slug: `${testPrefix}-tenant`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#112233' },
      },
    });
    tenantId = tenant.json<{ id: string }>().id;
    const store = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/stores`,
      headers: owner,
      payload: { name: 'Centre', code: 'centre', timezone: 'Africa/Casablanca', hours },
    });
    storeId = store.json<{ id: string }>().id;
    const second = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/stores`,
      headers: owner,
      payload: { name: 'Port', code: 'port', timezone: 'Africa/Casablanca', hours },
    });
    secondStoreId = second.json<{ id: string }>().id;
    // Un manager limité au premier magasin.
    const membership = randomUUID();
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, 'Store manager', 'ACTIVE', now(), now())`,
      [managerUser, `${testPrefix}-manager`],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores, created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, 'MANAGER', 'ACTIVE', false, now(), now(), NULL)`,
      [membership, tenantId, managerUser],
    );
    await ownerPool.query(
      `INSERT INTO staff_store_scope (id, tenant_id, staff_membership_id, store_id, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [randomUUID(), tenantId, membership, storeId],
    );
  });

  afterAll(async () => {
    await closeApplication();
    const tenants = 'SELECT id FROM tenant WHERE slug LIKE $1';
    for (const table of ['audit_event', 'staff_store_scope', 'store', 'staff_membership'])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  it('returns measured zeros, a full daily series and the formula inputs', async () => {
    const day = today();
    const response = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantId}/results?from=${day}&to=${day}&storeId=${storeId}`,
      headers: owner,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      tenantId,
      storeId,
      from: day,
      to: day,
      timezone: 'Africa/Casablanca',
      visits: 0,
      activeMembers: 0,
      returnRate: null,
      rewardsFulfilled: 0,
      daily: [{ day, visits: 0, activeMembers: 0 }],
    });
  });

  it('compares only the stores the staff member may read (FID-61)', async () => {
    const day = today();
    const url = `/v1/tenants/${tenantId}/results/analytics?from=${day}&to=${day}`;
    const all = await server.inject({ method: 'GET', url, headers: owner });
    expect(all.statusCode).toBe(200);
    expect(all.headers['cache-control']).toBe('no-store');
    const body = businessAnalyticsResponseSchema.parse(all.json());
    expect(body.stores.map((store) => store.name)).toEqual(['Centre', 'Port']);
    expect(body.returnCohort).toMatchObject({ windowDays: 30, members: 0, rate: null });

    const own = await server.inject({
      method: 'GET',
      url: `${url}&storeId=${storeId}`,
      headers: manager,
    });
    expect(own.statusCode).toBe(200);
    expect(
      businessAnalyticsResponseSchema.parse(own.json()).stores.map((store) => store.storeId),
    ).toEqual([storeId]);
    for (const query of ['', `&storeId=${secondStoreId}`])
      expect(
        (await server.inject({ method: 'GET', url: `${url}${query}`, headers: manager }))
          .statusCode,
      ).toBe(403);
    expect((await server.inject({ method: 'GET', url, headers: stranger })).statusCode).toBe(403);
  });

  it('refuses bad periods, unknown stores and staff of other businesses', async () => {
    const base = `/v1/tenants/${tenantId}/results`;
    const tooLong = await server.inject({
      method: 'GET',
      url: `${base}?from=2026-01-01&to=2026-12-31`,
      headers: owner,
    });
    expect(tooLong.statusCode).toBe(422);
    expect(tooLong.json()).toMatchObject({ code: 'RESULTS_PERIOD_INVALID' });

    const malformed = await server.inject({
      method: 'GET',
      url: `${base}?from=hier&to=2026-12-31&extra=1`,
      headers: owner,
    });
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json()).toMatchObject({ code: 'VALIDATION_FAILED' });

    const unknown = await server.inject({
      method: 'GET',
      url: `${base}?from=${today()}&to=${today()}&storeId=${randomUUID()}`,
      headers: owner,
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ code: 'RESULTS_STORE_NOT_FOUND' });

    const forbidden = await server.inject({
      method: 'GET',
      url: `${base}?from=${today()}&to=${today()}`,
      headers: stranger,
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
