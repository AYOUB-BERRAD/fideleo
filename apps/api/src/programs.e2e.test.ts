import { randomUUID } from 'node:crypto';
import type { StaffRole } from '@fideleo/domain';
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
const testPrefix = `fid28-api-${randomUUID().slice(0, 8)}`;

describe('versioned loyalty programs API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const ownerHeaders = { authorization: 'Bearer owner-token' };
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantA = '';
  let tenantB = '';
  let programId = '';
  let firstVersionId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-token', `${testPrefix}-owner`, 'Program owner');
    sessions.register('customer-token', `${testPrefix}-customer`, 'Customer', 'customer');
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
        headers: ownerHeaders,
        payload: {
          name: `Program tenant ${suffix}`,
          slug: `${testPrefix}-${suffix}`,
          locale: 'fr-FR',
          brandConfiguration: { primaryColor: '#123ABC' },
        },
      });
      expect(response.statusCode).toBe(201);
      return response.json<{ id: string }>().id;
    };
    tenantA = await createTenant('a');
    tenantB = await createTenant('b');
  });

  afterAll(async () => {
    await closeApplication();
    await ownerPool.end();
  });

  it('creates the sole active program and hides cross-tenant resources', async () => {
    const created = await server.inject({
      method: 'POST',
      url: '/v1/business/programs',
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: { name: 'Programme principal' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.headers.etag).toBe('"published-0"');
    programId = created.json<{ id: string }>().id;

    const duplicate = await server.inject({
      method: 'POST',
      url: '/v1/business/programs',
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: { name: 'Deuxième programme' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: 'PROGRAM_ALREADY_EXISTS' });

    const crossTenant = await server.inject({
      method: 'GET',
      url: `/v1/business/programs/${programId}/versions`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantB },
    });
    expect(crossTenant.statusCode).toBe(404);
    expect(crossTenant.json()).toMatchObject({ code: 'PROGRAM_NOT_FOUND' });
  });

  it('configures, previews, and publishes a POINTS DRAFT with exact If-Match', async () => {
    const draft = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: {
        mode: 'POINTS',
        timezone: 'Africa/Nouakchott',
        effectiveFrom: '2026-10-01T00:00:00.000Z',
        expirationPolicy: { kind: 'AFTER_DAYS', days: 30 },
      },
    });
    expect(draft.statusCode).toBe(201);
    expect(draft.json()).toMatchObject({
      expiresAfterDays: null,
      expirationPolicy: { kind: 'AFTER_DAYS', days: 30 },
    });
    firstVersionId = draft.json<{ id: string }>().id;

    const updatedPolicy = await server.inject({
      method: 'PATCH',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: { expirationPolicy: { kind: 'NEVER' } },
    });
    expect(updatedPolicy.statusCode).toBe(200);
    expect(updatedPolicy.json()).toMatchObject({
      expiresAfterDays: null,
      expirationPolicy: { kind: 'NEVER' },
    });
    for (const days of [0, -1, 36_501]) {
      const invalidPolicy = await server.inject({
        method: 'PATCH',
        url: `/v1/business/programs/${programId}/versions/${firstVersionId}`,
        headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
        payload: { expirationPolicy: { kind: 'AFTER_DAYS', days } },
      });
      expect(invalidPolicy.statusCode).toBe(422);
      expect(invalidPolicy.json()).toMatchObject({
        code: 'PROGRAM_EXPIRATION_POLICY_INVALID',
      });
    }

    const rules = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/rules`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: {
        rules: [
          {
            priority: 1,
            trigger: 'QUALIFYING_ACTIVITY',
            config: { type: 'FIXED_POINTS', units: 7 },
          },
        ],
      },
    });
    expect(rules.statusCode).toBe(200);

    const visitsConfiguration = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/configuration`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: {
        mode: 'VISITS',
        timezone: 'Africa/Nouakchott',
        effectiveFrom: '2026-10-01T00:00:00.000Z',
        expirationPolicy: { kind: 'NEVER' },
        rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
      },
    });
    expect(visitsConfiguration.statusCode, visitsConfiguration.body).toBe(200);
    expect(visitsConfiguration.json()).toMatchObject({
      mode: 'VISITS',
      rules: [{ config: { type: 'FIXED_VISIT' } }],
    });

    const pointsConfiguration = await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/configuration`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: {
        mode: 'POINTS',
        timezone: 'Africa/Nouakchott',
        effectiveFrom: '2026-10-01T00:00:00.000Z',
        expirationPolicy: { kind: 'NEVER' },
        rules: [
          {
            priority: 1,
            trigger: 'QUALIFYING_ACTIVITY',
            config: { type: 'FIXED_POINTS', units: 7 },
          },
        ],
      },
    });
    expect(pointsConfiguration.statusCode, pointsConfiguration.body).toBe(200);
    expect(pointsConfiguration.json()).toMatchObject({
      mode: 'POINTS',
      rules: [{ config: { type: 'FIXED_POINTS', units: 7 } }],
    });

    const preview = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/preview`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ mode: 'POINTS', units: 7 });
    expect(preview.headers.etag).toMatch(/^"draft-\d+"$/u);

    const missingPrecondition = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/engagement-publication`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
    });
    expect(missingPrecondition.statusCode).toBe(428);
    expect(missingPrecondition.json()).toMatchObject({ code: 'PROGRAM_VERSION_REQUIRED' });

    const missingDraftPrecondition = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/engagement-publication`,
      headers: {
        ...ownerHeaders,
        'x-tenant-id': tenantA,
        'if-match': '"published-0"',
      },
    });
    expect(missingDraftPrecondition.statusCode).toBe(428);
    expect(missingDraftPrecondition.json()).toMatchObject({ code: 'PROGRAM_VERSION_REQUIRED' });

    const published = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}/engagement-publication`,
      headers: {
        ...ownerHeaders,
        'x-tenant-id': tenantA,
        'if-match': '"published-0"',
        'if-draft-match': preview.headers.etag!,
      },
    });
    expect(published.statusCode).toBe(200);
    expect(published.headers.etag).toBe('"published-1"');
    expect(published.json()).toMatchObject({ status: 'PUBLISHED', version: 1 });

    const immutable = await server.inject({
      method: 'PATCH',
      url: `/v1/business/programs/${programId}/versions/${firstVersionId}`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: { expirationPolicy: { kind: 'AFTER_DAYS', days: 15 } },
    });
    expect(immutable.statusCode).toBe(409);
    expect(immutable.json()).toMatchObject({ code: 'PROGRAM_VERSION_NOT_DRAFT' });
  });

  it('rejects stale publication without changing the current version', async () => {
    const draft = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: {
        mode: 'VISITS',
        timezone: 'UTC',
        effectiveFrom: '2026-11-01T00:00:00.000Z',
      },
    });
    const versionId = draft.json<{ id: string }>().id;
    await server.inject({
      method: 'PUT',
      url: `/v1/business/programs/${programId}/versions/${versionId}/rules`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: {
        rules: [{ priority: 1, trigger: 'QUALIFYING_ACTIVITY', config: { type: 'FIXED_VISIT' } }],
      },
    });
    const preview = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/preview`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
    });
    expect(preview.statusCode, preview.body).toBe(200);
    const stale = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/engagement-publication`,
      headers: {
        ...ownerHeaders,
        'x-tenant-id': tenantA,
        'if-match': '"published-0"',
        'if-draft-match': preview.headers.etag!,
      },
    });
    expect(stale.statusCode).toBe(412);
    expect(stale.json()).toMatchObject({ code: 'PROGRAM_VERSION_PRECONDITION_FAILED' });
    const changed = await server.inject({
      method: 'PATCH',
      url: `/v1/business/programs/${programId}/versions/${versionId}`,
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
      payload: { timezone: 'Africa/Nouakchott' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const staleDraft = await server.inject({
      method: 'POST',
      url: `/v1/business/programs/${programId}/versions/${versionId}/engagement-publication`,
      headers: {
        ...ownerHeaders,
        'x-tenant-id': tenantA,
        'if-match': '"published-1"',
        'if-draft-match': preview.headers.etag!,
      },
    });
    expect(staleDraft.statusCode).toBe(412);
    expect(staleDraft.json()).toMatchObject({ code: 'PROGRAM_VERSION_PRECONDITION_FAILED' });
    const active = await server.inject({
      method: 'GET',
      url: '/v1/business/programs',
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
    });
    expect(active.headers.etag).toBe('"published-1"');
  });

  it('allows OWNER only under the existing programs.publish matrix and rejects Customer bearer', async () => {
    const createdAt = new Date('2026-09-16T09:00:00.000Z');
    for (const role of [
      'MANAGER',
      'CASHIER',
      'MARKETING',
      'ANALYST',
    ] as const satisfies StaffRole[]) {
      const subject = `${testPrefix}-${role.toLowerCase()}`;
      const userId = randomUUID();
      sessions.register(`${role.toLowerCase()}-token`, subject, role);
      await ownerPool.query(
        `INSERT INTO staff_user (
           id, provider, subject, display_name, status, created_at, updated_at
         ) VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
        [userId, subject, role, createdAt],
      );
      await ownerPool.query(
        `INSERT INTO staff_membership (
           id, tenant_id, staff_user_id, role, status, all_stores,
           created_at, updated_at, revoked_at
         ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
        [
          randomUUID(),
          tenantA,
          userId,
          role,
          role === 'MANAGER' || role === 'MARKETING',
          createdAt,
        ],
      );
      const denied = await server.inject({
        method: 'GET',
        url: '/v1/business/programs',
        headers: {
          authorization: `Bearer ${role.toLowerCase()}-token`,
          'x-tenant-id': tenantA,
        },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
    }

    const customer = await server.inject({
      method: 'GET',
      url: '/v1/business/programs',
      headers: { authorization: 'Bearer customer-token', 'x-tenant-id': tenantA },
    });
    expect(customer.statusCode).toBe(401);
    expect(customer.json()).toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });

    const owner = await server.inject({
      method: 'GET',
      url: '/v1/business/programs',
      headers: { ...ownerHeaders, 'x-tenant-id': tenantA },
    });
    expect(owner.statusCode).toBe(200);
  });
});
