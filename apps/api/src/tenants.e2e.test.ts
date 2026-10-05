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
const testPrefix = `fid19-api-${randomUUID().slice(0, 8)}`;

describe('tenant onboarding API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const authenticationHeaders = { authorization: 'Bearer owner-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-token', `${testPrefix}-owner`, 'Tenant owner');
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
      'DELETE FROM staff_membership WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  it('validates create payloads as application/problem+json', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: authenticationHeaders,
      payload: {
        name: 'Invalid brand',
        slug: `${testPrefix}-invalid`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: 'blue', secret: 'not-allowed' },
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED', status: 422 });
  });

  it('creates, rejects a duplicate with a stable error, and suspends a tenant', async () => {
    const payload = {
      name: 'API tenant',
      slug: `${testPrefix} Public`,
      locale: 'fr-FR',
      brandConfiguration: { primaryColor: '#aabbcc' },
    };
    const creation = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: authenticationHeaders,
      payload,
    });
    expect(creation.statusCode).toBe(201);
    expect(creation.json()).toMatchObject({
      name: payload.name,
      slug: `${testPrefix}-public`,
      status: 'ACTIVE',
      brandConfiguration: { primaryColor: '#AABBCC' },
    });

    const duplicate = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: authenticationHeaders,
      payload,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.headers['content-type']).toContain('application/problem+json');
    expect(duplicate.json()).toMatchObject({ code: 'TENANT_SLUG_CONFLICT', status: 409 });
    expect(duplicate.body).not.toContain('23505');
    expect(duplicate.body).not.toContain('tenant_slug_key');

    const tenantId = creation.json<{ id: string }>().id;
    const suspension = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/suspension`,
      headers: authenticationHeaders,
    });
    expect(suspension.statusCode).toBe(200);
    expect(suspension.json()).toMatchObject({ id: tenantId, status: 'SUSPENDED' });

    const audit = await ownerPool.query<{ action: string; actor_ref: string }>(
      'SELECT action, actor_ref FROM audit_event WHERE tenant_id = $1 ORDER BY occurred_at, id',
      [tenantId],
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows.map(({ action }) => action)).toEqual(['tenant.created', 'tenant.suspended']);
    expect(audit.rows.every(({ actor_ref }) => actor_ref.startsWith('staff-membership:'))).toBe(
      true,
    );
  });

  it('keeps health public and rejects unauthenticated business routes', async () => {
    const health = await server.inject({
      method: 'GET',
      url: '/v1/health/live',
      headers: {
        'x-request-id': '4f7092d1-5d3b-4188-9958-9c9eb7e65c78',
        'x-correlation-id': '914cb9ac-2d13-4c9b-9b76-f60826a8973c',
      },
    });
    expect(health.statusCode).toBe(200);
    expect(health.headers['x-request-id']).toBe('4f7092d1-5d3b-4188-9958-9c9eb7e65c78');
    expect(health.headers['x-correlation-id']).toBe('914cb9ac-2d13-4c9b-9b76-f60826a8973c');
    const protectedResponse = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      payload: {},
    });
    expect(protectedResponse.statusCode).toBe(401);
    expect(protectedResponse.json()).toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });
});
