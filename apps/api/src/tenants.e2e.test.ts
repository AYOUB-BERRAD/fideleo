import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid19-api-${randomUUID().slice(0, 8)}`;

describe('tenant onboarding API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const application = await createApiApplication();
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
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  it('validates create payloads as application/problem+json', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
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
    const creation = await server.inject({ method: 'POST', url: '/v1/tenants', payload });
    expect(creation.statusCode).toBe(201);
    expect(creation.json()).toMatchObject({
      name: payload.name,
      slug: `${testPrefix}-public`,
      status: 'ACTIVE',
      brandConfiguration: { primaryColor: '#AABBCC' },
    });

    const duplicate = await server.inject({ method: 'POST', url: '/v1/tenants', payload });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.headers['content-type']).toContain('application/problem+json');
    expect(duplicate.json()).toMatchObject({ code: 'TENANT_SLUG_CONFLICT', status: 409 });
    expect(duplicate.body).not.toContain('23505');
    expect(duplicate.body).not.toContain('tenant_slug_key');

    const tenantId = creation.json<{ id: string }>().id;
    const suspension = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/suspension`,
    });
    expect(suspension.statusCode).toBe(200);
    expect(suspension.json()).toMatchObject({ id: tenantId, status: 'SUSPENDED' });

    const audit = await ownerPool.query<{ action: string }>(
      'SELECT action FROM audit_event WHERE tenant_id = $1 ORDER BY occurred_at, id',
      [tenantId],
    );
    expect(audit.rows).toEqual([{ action: 'tenant.created' }, { action: 'tenant.suspended' }]);
  });
});
