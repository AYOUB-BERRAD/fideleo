import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { createApiApplication } from './app';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid20-api-${randomUUID().slice(0, 8)}`;
const hours = {
  monday: [{ opensAt: '09:00', closesAt: '18:00' }],
  tuesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  wednesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  thursday: [{ opensAt: '09:00', closesAt: '18:00' }],
  friday: [{ opensAt: '09:00', closesAt: '18:00' }],
  saturday: [],
  sunday: [],
};

describe('store management API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const authenticationHeaders = { authorization: 'Bearer owner-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-token', `${testPrefix}-owner`, 'Store owner');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication();
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM store WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM staff_membership WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  async function createTenant(suffix: string) {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: authenticationHeaders,
      payload: {
        name: `Tenant ${suffix}`,
        slug: `${testPrefix}-${suffix}`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#112233' },
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ id: string }>();
  }

  const storePayload = {
    name: 'Boutique Centre',
    code: 'Centre Ville',
    timezone: 'Africa/Nouakchott',
    hours,
  };

  it('validates store payloads as application/problem+json', async () => {
    const tenant = await createTenant('validation');
    const response = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenant.id}/stores`,
      headers: authenticationHeaders,
      payload: { ...storePayload, timezone: 'Mars/Olympus' },
    });

    expect(response.statusCode).toBe(422);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED', status: 422 });
  });

  it('creates, reads, updates, and audits a tenant-scoped store over HTTP', async () => {
    const tenant = await createTenant('lifecycle');
    const creation = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenant.id}/stores`,
      headers: authenticationHeaders,
      payload: storePayload,
    });
    expect(creation.statusCode).toBe(201);
    expect(creation.headers.etag).toBe('"1"');
    expect(creation.json()).toMatchObject({
      tenantId: tenant.id,
      code: 'centre-ville',
      status: 'ACTIVE',
      brandConfiguration: { primaryColor: '#112233' },
      brandOverride: null,
      brandSource: 'TENANT',
      version: '1',
    });

    const storeId = creation.json<{ id: string }>().id;
    const read = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenant.id}/stores/${storeId}`,
      headers: authenticationHeaders,
    });
    expect(read.statusCode).toBe(200);
    expect(read.headers.etag).toBe('"1"');

    const update = await server.inject({
      method: 'PATCH',
      url: `/v1/tenants/${tenant.id}/stores/${storeId}`,
      headers: { ...authenticationHeaders, 'if-match': '"1"' },
      payload: { brandConfiguration: { primaryColor: '#AABBCC' }, status: 'SUSPENDED' },
    });
    expect(update.statusCode).toBe(200);
    expect(update.headers.etag).toBe('"2"');
    expect(update.json()).toMatchObject({
      status: 'SUSPENDED',
      brandConfiguration: { primaryColor: '#AABBCC' },
      brandSource: 'STORE',
      version: '2',
    });

    const stale = await server.inject({
      method: 'PATCH',
      url: `/v1/tenants/${tenant.id}/stores/${storeId}`,
      headers: { ...authenticationHeaders, 'if-match': '"1"' },
      payload: { name: 'Stale update' },
    });
    expect(stale.statusCode).toBe(412);
    expect(stale.json()).toMatchObject({ code: 'STORE_VERSION_CONFLICT' });

    const audit = await ownerPool.query<{ action: string }>(
      `SELECT action FROM audit_event
       WHERE tenant_id = $1 AND resource_id = $2 ORDER BY occurred_at, id`,
      [tenant.id, storeId],
    );
    expect(audit.rows).toEqual([{ action: 'store.created' }, { action: 'store.updated' }]);
  });

  it('stores a Google review link, refuses non-Google links and removes it (FID-86)', async () => {
    const tenant = await createTenant('review-link');
    const creation = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenant.id}/stores`,
      headers: authenticationHeaders,
      payload: storePayload,
    });
    expect(creation.json()).toMatchObject({ googleReviewUrl: null });
    const storeId = creation.json<{ id: string }>().id;
    const url = `/v1/tenants/${tenant.id}/stores/${storeId}`;

    const saved = await server.inject({
      method: 'PATCH',
      url,
      headers: { ...authenticationHeaders, 'if-match': '"1"' },
      payload: { googleReviewUrl: ' https://g.page/r/CabcDEF123/review ' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      googleReviewUrl: 'https://g.page/r/CabcDEF123/review',
      version: '2',
    });

    const foreign = await server.inject({
      method: 'PATCH',
      url,
      headers: { ...authenticationHeaders, 'if-match': '"2"' },
      payload: { googleReviewUrl: 'https://avis-faux.example/r/abc' },
    });
    expect(foreign.statusCode).toBe(422);
    expect(foreign.headers['content-type']).toContain('application/problem+json');
    expect(foreign.json()).toMatchObject({ code: 'STORE_INVALID' });

    const removed = await server.inject({
      method: 'PATCH',
      url,
      headers: { ...authenticationHeaders, 'if-match': '"2"' },
      payload: { googleReviewUrl: null },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toMatchObject({ googleReviewUrl: null, version: '3' });
  });

  it('rejects duplicate codes and cross-tenant references without leaking PostgreSQL details', async () => {
    const [tenantA, tenantB] = await Promise.all([
      createTenant('scope-a'),
      createTenant('scope-b'),
    ]);
    const creation = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA.id}/stores`,
      headers: authenticationHeaders,
      payload: storePayload,
    });
    expect(creation.statusCode).toBe(201);

    const duplicate = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA.id}/stores`,
      headers: authenticationHeaders,
      payload: { ...storePayload, code: 'centre-ville' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.headers['content-type']).toContain('application/problem+json');
    expect(duplicate.json()).toMatchObject({ code: 'STORE_CODE_CONFLICT' });
    expect(duplicate.body).not.toContain('23505');
    expect(duplicate.body).not.toContain('store_tenant_code_key');

    const storeId = creation.json<{ id: string }>().id;
    const crossTenantRead = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantB.id}/stores/${storeId}`,
      headers: authenticationHeaders,
    });
    expect(crossTenantRead.statusCode).toBe(404);
    expect(crossTenantRead.json()).toMatchObject({ code: 'STORE_NOT_FOUND' });

    const crossTenantUpdate = await server.inject({
      method: 'PATCH',
      url: `/v1/tenants/${tenantB.id}/stores/${storeId}`,
      headers: { ...authenticationHeaders, 'if-match': '"1"' },
      payload: { name: 'Cross-tenant write' },
    });
    expect(crossTenantUpdate.statusCode).toBe(404);
  });
});
