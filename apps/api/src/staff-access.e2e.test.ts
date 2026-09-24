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
const testPrefix = `fid21-api-${randomUUID().slice(0, 8)}`;
const hours = {
  monday: [{ opensAt: '09:00', closesAt: '18:00' }],
  tuesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  wednesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  thursday: [{ opensAt: '09:00', closesAt: '18:00' }],
  friday: [{ opensAt: '09:00', closesAt: '18:00' }],
  saturday: [],
  sunday: [],
};

describe('staff access API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const membershipIds = new Map<string, string>();
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;
  let tenantA: string;
  let tenantB: string;
  let storeA1: string;
  let storeA2: string;
  let storeB: string;

  const headers = (token: string) => ({ authorization: `Bearer ${token}` });

  async function createTenant(token: string, suffix: string): Promise<string> {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: headers(token),
      payload: {
        name: `Tenant ${suffix}`,
        slug: `${testPrefix}-${suffix}`,
        locale: 'fr-FR',
        brandConfiguration: { primaryColor: '#123456' },
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ id: string }>().id;
  }

  async function createStore(token: string, tenantId: string, code: string): Promise<string> {
    const response = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/stores`,
      headers: headers(token),
      payload: {
        name: `Store ${code}`,
        code,
        timezone: 'Africa/Nouakchott',
        hours,
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ id: string }>().id;
  }

  async function grant(
    token: string,
    role: StaffRole,
    options: { tenantId?: string; storeIds?: string[]; allStores?: boolean } = {},
  ): Promise<void> {
    const userId = randomUUID();
    const membershipId = randomUUID();
    const now = new Date();
    const subject = `${testPrefix}-${token}`;
    sessions.register(token, subject, `${role} test`);
    await ownerPool.query(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, subject, `${role} test`, now],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
      [
        membershipId,
        options.tenantId ?? tenantA,
        userId,
        role,
        options.allStores ?? role === 'OWNER',
        now,
      ],
    );
    for (const storeId of options.storeIds ?? []) {
      await ownerPool.query(
        `INSERT INTO staff_store_scope (
           id, tenant_id, staff_membership_id, store_id, created_at
         ) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), options.tenantId ?? tenantA, membershipId, storeId, now],
      );
    }
    membershipIds.set(token, membershipId);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('owner-a', `${testPrefix}-owner-a`, 'Owner A');
    sessions.register('owner-b', `${testPrefix}-owner-b`, 'Owner B');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FakeCustomerSessions(),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();

    tenantA = await createTenant('owner-a', 'tenant-a');
    tenantB = await createTenant('owner-b', 'tenant-b');
    storeA1 = await createStore('owner-a', tenantA, 'a-one');
    storeA2 = await createStore('owner-a', tenantA, 'a-two');
    storeB = await createStore('owner-b', tenantB, 'b-one');
    await grant('manager', 'MANAGER', { storeIds: [storeA1] });
    await grant('cashier', 'CASHIER', { storeIds: [storeA1] });
    await grant('marketing', 'MARKETING', { storeIds: [storeA1] });
    await grant('analyst', 'ANALYST', { storeIds: [storeA1] });
  });

  afterAll(async () => {
    await closeApplication();
    await ownerPool.query(
      'DELETE FROM audit_event WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM staff_store_scope WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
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

  it.each([
    ['owner-a', 200],
    ['manager', 200],
    ['cashier', 200],
    ['marketing', 200],
    ['analyst', 200],
  ])('applies store read access for role token %s', async (token, status) => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantA}/stores/${storeA1}`,
      headers: headers(token),
    });
    expect(response.statusCode).toBe(status);
  });

  it('prevents a staff identity from selecting another tenant', async () => {
    const response = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantB}/stores/${storeB}`,
      headers: headers('manager'),
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
  });

  it.each(['manager', 'cashier', 'marketing', 'analyst'])(
    'enforces the explicit store scope for %s',
    async (token) => {
      const response = await server.inject({
        method: 'GET',
        url: `/v1/tenants/${tenantA}/stores/${storeA2}`,
        headers: headers(token),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: 'STAFF_STORE_FORBIDDEN' });
    },
  );

  it('projects only active operation contexts and derives capabilities from the role matrix', async () => {
    const cashier = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('cashier'),
    });
    expect(cashier.statusCode).toBe(200);
    expect(cashier.json()).toEqual({
      contexts: [
        {
          tenantId: tenantA,
          tenantName: 'Tenant tenant-a',
          staffMembershipId: membershipIds.get('cashier'),
          role: 'CASHIER',
          stores: [
            {
              storeId: storeA1,
              storeName: 'Store a-one',
              canResolveQr: true,
              canEarn: true,
              canFulfill: true,
            },
          ],
        },
      ],
    });

    const owner = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('owner-a'),
    });
    expect(owner.statusCode).toBe(200);
    expect(
      owner.json<{ contexts: Array<{ stores: Array<{ storeId: string }> }> }>().contexts[0]!.stores,
    ).toEqual(
      expect.arrayContaining([
        {
          storeId: storeA1,
          storeName: 'Store a-one',
          canResolveQr: true,
          canEarn: true,
          canFulfill: true,
        },
        {
          storeId: storeA2,
          storeName: 'Store a-two',
          canResolveQr: true,
          canEarn: true,
          canFulfill: true,
        },
      ]),
    );

    const marketing = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('marketing'),
    });
    expect(marketing.statusCode).toBe(200);
    expect(marketing.json()).toMatchObject({
      contexts: [
        {
          tenantId: tenantA,
          role: 'MARKETING',
          stores: [{ canResolveQr: false, canEarn: false, canFulfill: false }],
        },
      ],
    });
  });

  it('never exposes another Staff identity contexts and drops revoked memberships', async () => {
    const before = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('manager'),
    });
    expect(before.json<{ contexts: Array<{ tenantId: string }> }>().contexts).toHaveLength(1);
    expect(before.json<{ contexts: Array<{ tenantId: string }> }>().contexts[0]!.tenantId).toBe(
      tenantA,
    );
    await ownerPool.query(
      `UPDATE staff_membership
       SET status='REVOKED', revoked_at=clock_timestamp(), updated_at=clock_timestamp()
       WHERE id=$1`,
      [membershipIds.get('manager')],
    );
    const after = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('manager'),
    });
    expect(after.statusCode).toBe(200);
    expect(after.json()).toEqual({ contexts: [] });
    await ownerPool.query(
      `UPDATE staff_membership SET status='ACTIVE', revoked_at=NULL, updated_at=clock_timestamp()
       WHERE id=$1`,
      [membershipIds.get('manager')],
    );
  });

  it('drops operation contexts when the WorkOS session is revoked', async () => {
    sessions.revokeToken('cashier');
    const response = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('cashier'),
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'SESSION_REVOKED' });
    sessions.restoreToken('cashier');
  });

  it('excludes suspended stores and tenants from the operation workstation', async () => {
    await ownerPool.query(
      `UPDATE store SET status='SUSPENDED', suspended_at=clock_timestamp(), updated_at=clock_timestamp()
       WHERE id=$1`,
      [storeA2],
    );
    const withoutStore = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('owner-a'),
    });
    expect(
      withoutStore.json<{ contexts: Array<{ stores: Array<{ storeId: string }> }> }>().contexts[0]!
        .stores,
    ).toEqual([
      {
        storeId: storeA1,
        storeName: 'Store a-one',
        canResolveQr: true,
        canEarn: true,
        canFulfill: true,
      },
    ]);
    await ownerPool.query(
      `UPDATE store SET status='ACTIVE', suspended_at=NULL, updated_at=clock_timestamp() WHERE id=$1`,
      [storeA2],
    );

    await ownerPool.query(
      `UPDATE tenant SET status='SUSPENDED', suspended_at=clock_timestamp(), updated_at=clock_timestamp()
       WHERE id=$1`,
      [tenantB],
    );
    const withoutTenant = await server.inject({
      method: 'GET',
      url: '/v1/business/operation-contexts',
      headers: headers('owner-b'),
    });
    expect(withoutTenant.json()).toEqual({ contexts: [] });
    await ownerPool.query(
      `UPDATE tenant SET status='ACTIVE', suspended_at=NULL, updated_at=clock_timestamp() WHERE id=$1`,
      [tenantB],
    );
  });

  it('allows a scoped manager to mutate its store and audits the membership identity', async () => {
    const response = await server.inject({
      method: 'PATCH',
      url: `/v1/tenants/${tenantA}/stores/${storeA1}`,
      headers: { ...headers('manager'), 'if-match': '"1"' },
      payload: { name: 'Managed store' },
    });
    expect(response.statusCode).toBe(200);
    const audit = await ownerPool.query<{ actor_ref: string }>(
      `SELECT actor_ref FROM audit_event
       WHERE tenant_id = $1 AND resource_id = $2 AND action = 'store.updated'
       ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [tenantA, storeA1],
    );
    expect(audit.rows[0]?.actor_ref).toBe(`staff-membership:${membershipIds.get('manager')}`);
  });

  it.each(['cashier', 'marketing', 'analyst'])(
    'forbids store configuration changes for %s',
    async (token) => {
      const response = await server.inject({
        method: 'PATCH',
        url: `/v1/tenants/${tenantA}/stores/${storeA1}`,
        headers: { ...headers(token), 'if-match': '"2"' },
        payload: { name: 'Forbidden update' },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
    },
  );

  it('cuts sensitive commands after WorkOS session revocation', async () => {
    sessions.revokeToken('manager');
    const response = await server.inject({
      method: 'PATCH',
      url: `/v1/tenants/${tenantA}/stores/${storeA1}`,
      headers: { ...headers('manager'), 'if-match': '"2"' },
      payload: { name: 'Revoked session update' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ code: 'SESSION_REVOKED' });
    sessions.restoreToken('manager');
  });

  it('cuts commands immediately after PostgreSQL membership revocation', async () => {
    await ownerPool.query(
      `UPDATE staff_membership
       SET status = 'REVOKED', revoked_at = now(), updated_at = now()
       WHERE id = $1`,
      [membershipIds.get('manager')],
    );
    const response = await server.inject({
      method: 'PATCH',
      url: `/v1/tenants/${tenantA}/stores/${storeA1}`,
      headers: { ...headers('manager'), 'if-match': '"2"' },
      payload: { name: 'Revoked membership update' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'STAFF_MEMBERSHIP_REVOKED' });
  });

  it('revokes the current WorkOS session through the authenticated lifecycle endpoint', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/auth/session/revocation',
      headers: headers('cashier'),
    });
    expect(response.statusCode).toBe(204);
    await expect(
      sessions.assertActive({
        provider: 'workos',
        subject: `${testPrefix}-cashier`,
        displayName: 'CASHIER test',
        sessionId: 'session:cashier',
        sessionAudience: 'staff',
        authenticatedAt: new Date('2026-09-14T09:00:00Z'),
      }),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
  });
});
