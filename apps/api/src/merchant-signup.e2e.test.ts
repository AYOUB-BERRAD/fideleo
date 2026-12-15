import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { runMigrations } from '@fideleo/database';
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
// Base dédiée : le parcours complet publie programme et récompense, détruits avec la base.
const database = `fideleo_fid81_api_${randomUUID().replaceAll('-', '')}`;
const inDatabase = (value: string, name: string) => {
  const url = new URL(value);
  url.pathname = `/${name}`;
  return url.toString();
};

describe('merchant signup API (FID-81)', () => {
  const admin = new Pool({ connectionString: migrationUrl });
  let owner: Pool;
  const sessions = new FakeSessionAuthenticator();
  const headers = { authorization: 'Bearer signup-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${database}`);
    owner = new Pool({ connectionString: inDatabase(migrationUrl, database) });
    await runMigrations(owner, path.resolve('packages/database/migrations'));
    process.env.DATABASE_URL = inDatabase(runtimeUrl, database);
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
  }, 60_000);

  afterAll(async () => {
    await closeApplication();
    await owner.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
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

    // Parcours des écrans 2 et 3 de l'inscription web : magasin, puis carte à tampons publiée.
    const scoped = { ...headers, 'x-tenant-id': body.tenantId };
    const started = await server.inject({
      method: 'POST',
      url: '/v1/business/onboarding',
      headers: scoped,
      payload: {},
    });
    expect(started.statusCode, started.body).toBe(201);
    const onboardingId = started.json<{ id: string }>().id;
    const storeDraft = {
      brand: { primaryColor: '#00838F' },
      store: {
        name: `${testPrefix} Atlas`,
        code: 'principal',
        timezone: 'Africa/Casablanca',
        hours: {
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [],
          friday: [],
          saturday: [],
          sunday: [],
        },
      },
      teamDeferred: true,
    };
    let current = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${onboardingId}`,
      headers: { ...scoped, 'if-match': started.headers.etag! },
      payload: { currentStep: 'PROGRAM', draft: storeDraft },
    });
    expect(current.statusCode, current.body).toBe(200);
    current = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${onboardingId}/store`,
      headers: { ...scoped, 'if-match': current.headers.etag! },
      payload: {},
    });
    expect(current.statusCode, current.body).toBe(201);
    const afterStore = await server.inject({
      method: 'GET',
      url: '/v1/business/signup',
      headers,
    });
    expect(afterStore.json()).toEqual({ items: [] });

    current = await server.inject({
      method: 'PATCH',
      url: `/v1/business/onboarding/${onboardingId}`,
      headers: { ...scoped, 'if-match': current.headers.etag! },
      payload: {
        currentStep: 'REVIEW',
        draft: {
          ...storeDraft,
          program: { mode: 'VISITS', timezone: 'Africa/Casablanca' },
          reward: {
            name: 'Un café offert',
            description: '10 tampons, 1 par passage : Un café offert.',
            costUnits: '10',
            conditions: { kind: 'ALWAYS' },
            stock: { mode: 'UNLIMITED' },
          },
        },
      },
    });
    expect(current.statusCode, current.body).toBe(200);
    for (const kind of ['store', 'program', 'reward']) {
      current = await server.inject({
        method: 'POST',
        url: `/v1/business/onboarding/${onboardingId}/${kind}`,
        headers: { ...scoped, 'if-match': current.headers.etag! },
        payload: {},
      });
      expect(current.statusCode, `${kind}: ${current.body}`).toBe(201);
    }
    const published = await server.inject({
      method: 'POST',
      url: `/v1/business/onboarding/${onboardingId}/publication`,
      headers: { ...scoped, 'if-match': current.headers.etag! },
      payload: { confirmed: true },
    });
    expect(published.statusCode, published.body).toBe(201);
    expect(published.json()).toMatchObject({ status: 'COMPLETED' });

    const contexts = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers,
    });
    expect(
      contexts.json<{ contexts: Array<{ tenantId: string; role: string }> }>().contexts,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ tenantId: body.tenantId, role: 'OWNER' })]),
    );
  });
});
