import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const prefix = `fid44-api-${randomUUID().slice(0, 8)}`;

describe('FID-44 streak API', () => {
  const sessions = new FakeSessionAuthenticator();
  const headers = { authorization: 'Bearer owner-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantA = '';
  let tenantB = '';
  let programId = '';
  let versionId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-token', `${prefix}-owner`, 'Streak owner');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
    const createTenant = async (suffix: string) => {
      const response = await server.inject({
        method: 'POST',
        url: '/v1/tenants',
        headers,
        payload: {
          name: `Streak tenant ${suffix}`,
          slug: `${prefix}-${suffix}`,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#176B4D' },
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ id: string }>().id;
    };
    tenantA = await createTenant('a');
    tenantB = await createTenant('b');
    const program = await server.inject({
      method: 'POST',
      url: '/v1/business/programs',
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: { name: 'Programme streaks' },
    });
    programId = program.json<{ id: string }>().id;
    const draft = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions`,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        mode: 'VISITS',
        timezone: 'Europe/Paris',
        effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    versionId = draft.json<{ id: string }>().id;
    const rules = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${versionId}/rules`,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
      },
    });
    expect(rules.statusCode, rules.body).toBe(200);
  }, 30_000);

  afterAll(async () => closeApplication());

  it('validates, replaces, isolates, and freezes streak rules', async () => {
    const route = `/v1/business/programs/${programId}/versions/${versionId}/streaks`;
    const mismatch = await server.inject({
      method: 'PUT',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        rules: [
          {
            name: 'Wrong timezone',
            period: 'DAILY',
            timezone: 'UTC',
            targetPeriods: 3,
            bonusUnits: '0',
          },
        ],
      },
    });
    expect(mismatch.statusCode, mismatch.body).toBe(422);
    expect(mismatch.json()).toMatchObject({ code: 'STREAK_INVALID' });

    const saved = await server.inject({
      method: 'PUT',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        rules: [
          {
            name: 'Trois jours locaux',
            period: 'DAILY',
            timezone: 'Europe/Paris',
            targetPeriods: 3,
            bonusUnits: '5',
          },
        ],
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({
      items: [
        {
          name: 'Trois jours locaux',
          period: 'DAILY',
          timezone: 'Europe/Paris',
          targetPeriods: 3,
          bonusUnits: '5',
        },
      ],
    });
    const read = await server.inject({
      method: 'GET',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
    });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual(saved.json());
    const hidden = await server.inject({
      method: 'GET',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantB },
    });
    expect(hidden.statusCode, hidden.body).toBe(404);
    const preview = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/preview`,
      headers: { ...headers, 'x-tenant-id': tenantA },
    });
    const published = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/publication`,
      headers: {
        ...headers,
        'x-tenant-id': tenantA,
        'if-match': '"published-0"',
        'if-draft-match': preview.headers.etag!,
      },
    });
    expect(published.statusCode, published.body).toBe(200);
    const immutable = await server.inject({
      method: 'PUT',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: { rules: [] },
    });
    expect(immutable.statusCode, immutable.body).toBe(409);
    expect(immutable.json()).toMatchObject({ code: 'STREAK_VERSION_IMMUTABLE' });
  });
});
