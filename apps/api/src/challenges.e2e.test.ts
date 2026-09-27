import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const prefix = `fid43-api-${randomUUID().slice(0, 8)}`;

describe('FID-43 dated challenges API', () => {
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
    sessions.register('owner-token', `${prefix}-owner`, 'Challenge owner');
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
          name: `Challenge tenant ${suffix}`,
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
      payload: { name: 'Programme challenges' },
    });
    programId = program.json<{ id: string }>().id;
    const draft = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions`,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        mode: 'POINTS',
        timezone: 'UTC',
        effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    versionId = draft.json<{ id: string }>().id;
    const rules = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${versionId}/rules`,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        rules: [
          {
            priority: 1,
            trigger: 'QUALIFYING_ACTIVITY',
            config: { type: 'FIXED_POINTS', units: 10 },
          },
        ],
      },
    });
    expect(rules.statusCode, rules.body).toBe(200);
  }, 30_000);

  afterAll(async () => closeApplication());

  it('validates, replaces, reads, isolates, and freezes dated challenges', async () => {
    const route = `/v1/business/programs/${programId}/versions/${versionId}/challenges`;
    const startsAt = new Date(Date.now() - 30_000).toISOString();
    const endsAt = new Date(Date.now() + 3_600_000).toISOString();
    const invalid = await server.inject({
      method: 'PUT',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        challenges: [
          {
            name: 'Invalid period',
            metric: 'ACTIVITY_COUNT',
            target: '1',
            startsAt: endsAt,
            endsAt: startsAt,
            bonusUnits: '0',
            rewardVersionId: null,
            rewardExpiresAfterDays: null,
          },
        ],
      },
    });
    expect(invalid.statusCode, invalid.body).toBe(422);
    expect(invalid.json()).toMatchObject({ code: 'CHALLENGE_INVALID' });

    const overflow = await server.inject({
      method: 'PUT',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        challenges: [
          {
            name: 'Overflow',
            metric: 'EARNED_UNITS',
            target: '9223372036854775808',
            startsAt,
            endsAt,
            bonusUnits: '0',
            rewardVersionId: null,
            rewardExpiresAfterDays: null,
          },
        ],
      },
    });
    expect(overflow.statusCode, overflow.body).toBe(422);
    expect(overflow.json()).toMatchObject({ code: 'CHALLENGE_INVALID' });

    const saved = await server.inject({
      method: 'PUT',
      url: route,
      headers: { ...headers, 'x-tenant-id': tenantA },
      payload: {
        challenges: [
          {
            name: 'Deux visites datées',
            metric: 'ACTIVITY_COUNT',
            target: '2',
            startsAt,
            endsAt,
            bonusUnits: '10',
            rewardVersionId: null,
            rewardExpiresAfterDays: null,
          },
        ],
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({
      items: [
        {
          name: 'Deux visites datées',
          metric: 'ACTIVITY_COUNT',
          target: '2',
          bonusUnits: '10',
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
      payload: { challenges: [] },
    });
    expect(immutable.statusCode, immutable.body).toBe(409);
    expect(immutable.json()).toMatchObject({ code: 'CHALLENGE_VERSION_IMMUTABLE' });
  });
});
