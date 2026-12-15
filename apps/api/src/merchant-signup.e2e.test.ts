import { randomUUID } from 'node:crypto';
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
const testPrefix = `fid81-api-${randomUUID().slice(0, 8)}`;

describe('merchant signup API (FID-81)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const headers = { authorization: 'Bearer signup-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('signup-token', `${testPrefix}-owner`, 'Youssef');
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
    const tenants = 'SELECT id FROM tenant WHERE slug LIKE $1';
    for (const table of [
      'merchant_onboarding',
      'tenant_business_profile',
      'audit_event',
      'staff_membership',
    ])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.end();
  });

  it('requires a staff session', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/signup',
      payload: {},
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects an invalid payload or phone as problem+json', async () => {
    const base = {
      businessName: `${testPrefix} Atlas`,
      activity: 'CAFE',
      city: 'Casablanca',
      whatsappPhone: '0612345678',
    };
    for (const payload of [
      { ...base, activity: 'BANK' },
      { ...base, whatsappPhone: '+33612345678' },
      { ...base, extra: true },
    ]) {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/business/signup',
        headers,
        payload,
      });
      expect(response.statusCode).toBe(422);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
  });

  it('creates the tenant, makes the caller Owner and stores the profile', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/business/signup',
      headers,
      payload: {
        businessName: `${testPrefix} Atlas`,
        activity: 'CAFE',
        city: 'Casablanca',
        district: 'Maârif',
        whatsappPhone: '06 12 34 56 78',
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json<{ tenantId: string; slug: string }>();
    expect(body).toMatchObject({
      tenantName: `${testPrefix} Atlas`,
      profile: {
        activity: 'CAFE',
        city: 'Casablanca',
        district: 'Maârif',
        whatsappPhone: '+212612345678',
      },
    });
    expect(body.slug).toMatch(new RegExp(`^${testPrefix}-atlas-[a-z0-9]{6}$`, 'u'));

    const pending = await server.inject({ method: 'GET', url: '/v1/business/signup', headers });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toEqual({
      items: [
        {
          tenantId: body.tenantId,
          tenantName: `${testPrefix} Atlas`,
          createdAt: expect.any(String),
        },
      ],
    });

    const onboarding = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: { ...headers, 'x-tenant-id': body.tenantId },
      payload: {},
    });
    expect(onboarding.statusCode).toBe(201);
  });
});
