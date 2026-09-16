import type { Customer, StaffMembershipStatus, StaffRole, StaffUserStatus } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import type { CustomerAuthenticationResult, CustomerSessions } from './customer-sessions';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const testPrefix = `fid26-api-${randomUUID().slice(0, 8)}`;

class QrCustomerSessions implements CustomerSessions {
  constructor(
    private readonly sessions: FakeSessionAuthenticator,
    private readonly customers: Map<string, Customer>,
  ) {}

  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Authentication exchange is outside this QR test.'));
  }

  exchangeCode(): Promise<CustomerAuthenticationResult> {
    return this.unavailable();
  }

  refresh(): Promise<CustomerAuthenticationResult> {
    return this.unavailable();
  }

  async current(identity: Parameters<CustomerSessions['current']>[0]): Promise<Customer> {
    await this.sessions.assertActive(identity);
    const customer = this.customers.get(identity.subject);
    if (!customer) throw new Error('Unknown test Customer.');
    return customer;
  }

  recover(): Promise<void> {
    return Promise.resolve();
  }

  eraseIdentity(): Promise<void> {
    return Promise.resolve();
  }
}

describe('Customer QR issuance and Business resolution API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const customers = new Map<string, Customer>();
  const staffMemberships = new Map<string, string>();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeA2 = randomUUID();
  const storeB = randomUUID();
  const customerX = randomUUID();
  const customerWithoutMembership = randomUUID();
  const customerSuspendedMembership = randomUUID();
  const customerClosedMembership = randomUUID();
  const membershipA = randomUUID();
  const membershipB = randomUUID();
  const membershipSuspended = randomUUID();
  const membershipClosed = randomUUID();
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  async function cleanup(): Promise<void> {
    await ownerPool.query(
      `DELETE FROM qr_operation_context
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM customer_qr_token
       WHERE customer_id IN (SELECT id FROM customer WHERE subject LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM staff_store_scope
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM staff_membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query(
      `DELETE FROM store WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  async function addStaff(
    token: string,
    tenantId: string,
    role: StaffRole,
    options: {
      stores?: string[];
      membershipStatus?: StaffMembershipStatus;
      userStatus?: StaffUserStatus;
    } = {},
  ): Promise<void> {
    const userId = randomUUID();
    const membershipId = randomUUID();
    const createdAt = new Date();
    const subject = `${testPrefix}-${token}`;
    const membershipStatus = options.membershipStatus ?? 'ACTIVE';
    sessions.register(token, subject, `${role} FID-26`, 'staff');
    await ownerPool.query(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, 'workos', $2, $3, $4, $5, $5)`,
      [userId, subject, `${role} FID-26`, options.userStatus ?? 'ACTIVE', createdAt],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)`,
      [
        membershipId,
        tenantId,
        userId,
        role,
        membershipStatus,
        role === 'OWNER',
        createdAt,
        membershipStatus === 'REVOKED' ? createdAt : null,
      ],
    );
    for (const storeId of options.stores ?? []) {
      await ownerPool.query(
        `INSERT INTO staff_store_scope (
           id, tenant_id, staff_membership_id, store_id, created_at
         ) VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantId, membershipId, storeId, createdAt],
      );
    }
    staffMemberships.set(token, membershipId);
  }

  async function issue(customerToken: string): Promise<string> {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/me/qr-tokens',
      headers: auth(customerToken),
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ token: string }>().token;
  }

  function resolve(staffToken: string, token: string, tenantId = tenantA, storeId = storeA) {
    return server.inject({
      method: 'POST',
      url: '/v1/business/qr-resolutions',
      headers: auth(staffToken),
      payload: { token, tenantId, storeId },
    });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    await cleanup();
    const createdAt = new Date();
    for (const [id, suffix] of [
      [tenantA, 'tenant-a'],
      [tenantB, 'tenant-b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-26 ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, createdAt],
      );
    }
    const hours = {
      monday: [],
      tuesday: [],
      wednesday: [],
      thursday: [],
      friday: [],
      saturday: [],
      sunday: [],
    };
    for (const [id, tenantId, code] of [
      [storeA, tenantA, 'store-a'],
      [storeA2, tenantA, 'store-a2'],
      [storeB, tenantB, 'store-b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'UTC', 'ACTIVE', $5, $6, $6)`,
        [id, tenantId, `FID-26 ${code}`, code, hours, createdAt],
      );
    }
    for (const [id, token] of [
      [customerX, 'customer-x'],
      [customerWithoutMembership, 'customer-none'],
      [customerSuspendedMembership, 'customer-suspended'],
      [customerClosedMembership, 'customer-closed'],
    ] as const) {
      const subject = `${testPrefix}-${token}`;
      const customer: Customer = {
        id,
        provider: 'workos',
        subject,
        verifiedEmail: `${token}@example.test`,
        emailVerifiedAt: createdAt,
        status: 'ACTIVE',
        createdAt,
        updatedAt: createdAt,
        closedAt: null,
      };
      customers.set(subject, customer);
      sessions.register(token, subject, token, 'customer');
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [id, subject, customer.verifiedEmail, createdAt],
      );
    }
    for (const [id, tenantId, customerId, status] of [
      [membershipA, tenantA, customerX, 'ACTIVE'],
      [membershipB, tenantB, customerX, 'ACTIVE'],
      [membershipSuspended, tenantA, customerSuspendedMembership, 'SUSPENDED'],
      [membershipClosed, tenantA, customerClosedMembership, 'CLOSED'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, $7, NULL)`,
        [
          id,
          tenantId,
          customerId,
          status,
          createdAt,
          status === 'SUSPENDED' ? createdAt : null,
          status === 'CLOSED' ? createdAt : null,
        ],
      );
    }
    await addStaff('owner-a', tenantA, 'OWNER');
    await addStaff('owner-b', tenantB, 'OWNER');
    await addStaff('manager-a', tenantA, 'MANAGER', { stores: [storeA] });
    await addStaff('cashier-a', tenantA, 'CASHIER', { stores: [storeA] });
    await addStaff('marketing-a', tenantA, 'MARKETING', { stores: [storeA] });
    await addStaff('analyst-a', tenantA, 'ANALYST', { stores: [storeA] });
    await addStaff('suspended-a', tenantA, 'CASHIER', {
      stores: [storeA],
      membershipStatus: 'SUSPENDED',
    });
    await addStaff('revoked-a', tenantA, 'CASHIER', {
      stores: [storeA],
      membershipStatus: 'REVOKED',
    });
    await addStaff('identity-revoked-a', tenantA, 'CASHIER', {
      stores: [storeA],
      userStatus: 'REVOKED',
    });

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new QrCustomerSessions(sessions, customers),
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication?.();
    await cleanup();
    await ownerPool.end();
  });

  it('emits only a compact opaque token and server expiry to a Customer bearer', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/me/qr-tokens',
      headers: auth('customer-x'),
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json<Record<string, string>>();
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'token']);
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{32}$/u);
    const ttl = Date.parse(body.expiresAt!) - Date.now();
    expect(ttl).toBeGreaterThan(59_000);
    expect(ttl).toBeLessThanOrEqual(60_000);
    expect(response.body).not.toContain(customerX);
  });

  it('keeps Customer and Staff audiences disjoint with no public QR route', async () => {
    const staffIssue = await server.inject({
      method: 'POST',
      url: '/v1/me/qr-tokens',
      headers: auth('owner-a'),
    });
    const customerResolve = await server.inject({
      method: 'POST',
      url: '/v1/business/qr-resolutions',
      headers: auth('customer-x'),
      payload: { token: 'A'.repeat(32), tenantId: tenantA, storeId: storeA },
    });
    const publicIssue = await server.inject({ method: 'POST', url: '/v1/me/qr-tokens' });
    expect(staffIssue.statusCode).toBe(401);
    expect(customerResolve.statusCode).toBe(401);
    expect(publicIssue.statusCode).toBe(401);
  });

  it('returns only tenant A Membership and never exposes Customer global data or tenant B', async () => {
    const response = await resolve('owner-a', await issue('customer-x'));
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      resolutionId: expect.any(String),
      status: 'MEMBERSHIP_FOUND',
      membershipId: membershipA,
      membershipStatus: 'ACTIVE',
      expiresAt: expect.any(String),
    });
    for (const forbidden of [customerX, membershipB, tenantB, 'customerId', 'verifiedEmail']) {
      expect(response.body).not.toContain(forbidden);
    }
  });

  it('returns MEMBERSHIP_REQUIRED without creating a Membership or changing consent data', async () => {
    const before = await ownerPool.query<{ memberships: string; consents: string }>(
      `SELECT
         (SELECT count(*) FROM membership WHERE customer_id = ANY($1::uuid[]))::text AS memberships,
         (SELECT count(*) FROM consent_decision WHERE tenant_id = ANY($2::uuid[]))::text AS consents`,
      [
        [
          customerX,
          customerWithoutMembership,
          customerSuspendedMembership,
          customerClosedMembership,
        ],
        [tenantA, tenantB],
      ],
    );
    const response = await resolve('cashier-a', await issue('customer-none'));
    const after = await ownerPool.query<{ memberships: string; consents: string }>(
      `SELECT
         (SELECT count(*) FROM membership WHERE customer_id = ANY($1::uuid[]))::text AS memberships,
         (SELECT count(*) FROM consent_decision WHERE tenant_id = ANY($2::uuid[]))::text AS consents`,
      [
        [
          customerX,
          customerWithoutMembership,
          customerSuspendedMembership,
          customerClosedMembership,
        ],
        [tenantA, tenantB],
      ],
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      resolutionId: expect.any(String),
      status: 'MEMBERSHIP_REQUIRED',
      expiresAt: expect.any(String),
    });
    expect(response.body).not.toContain('membershipId');
    expect(response.body).not.toContain('customerId');
    expect(after.rows).toEqual(before.rows);
  });

  it.each([
    ['customer-suspended', membershipSuspended, 'SUSPENDED'],
    ['customer-closed', membershipClosed, 'CLOSED'],
  ])('preserves and minimally exposes %s lifecycle state', async (customerToken, id, status) => {
    const response = await resolve('manager-a', await issue(customerToken));
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ membershipId: id, membershipStatus: status });
    const row = await ownerPool.query<{ status: string }>(
      'SELECT status FROM membership WHERE id = $1',
      [id],
    );
    expect(row.rows).toEqual([{ status }]);
  });

  it('grants qr.resolve to Owner, scoped Manager and scoped Cashier only', async () => {
    for (const staffToken of ['owner-a', 'manager-a', 'cashier-a']) {
      const response = await resolve(staffToken, await issue('customer-x'));
      expect(response.statusCode, `${staffToken}: ${response.body}`).toBe(200);
    }
    for (const staffToken of ['marketing-a', 'analyst-a']) {
      const response = await resolve(staffToken, await issue('customer-x'));
      expect(response.statusCode, `${staffToken}: ${response.body}`).toBe(403);
      expect(response.json()).toMatchObject({ code: 'STAFF_ACCESS_DENIED' });
    }
  });

  it('enforces adversarial tenant/store combinations without consuming the token', async () => {
    const token = await issue('customer-x');
    const forbidden = [
      await resolve('cashier-a', token, tenantA, storeA2),
      await resolve('owner-a', token, tenantB, storeB),
      await resolve('owner-a', token, tenantB, storeA),
      await resolve('owner-a', token, tenantA, randomUUID()),
    ];
    expect(forbidden.every(({ statusCode }) => statusCode === 403)).toBe(true);
    const accepted = await resolve('cashier-a', token, tenantA, storeA);
    expect(accepted.statusCode, accepted.body).toBe(200);
  });

  it.each(['suspended-a', 'revoked-a', 'identity-revoked-a'])(
    'refuses non-active Staff state %s',
    async (staffToken) => {
      const response = await resolve(staffToken, await issue('customer-x'));
      expect(response.statusCode, response.body).toBe(403);
    },
  );

  it('makes replaced and consumed tokens indistinguishable from unknown tokens', async () => {
    const replaced = await issue('customer-x');
    const current = await issue('customer-x');
    const revokedResponse = await resolve('owner-a', replaced);
    const success = await resolve('owner-a', current);
    const replay = await resolve('owner-a', current);
    const unknown = await resolve('owner-a', 'A'.repeat(32));
    expect(success.statusCode, success.body).toBe(200);
    for (const response of [revokedResponse, replay, unknown]) {
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'QR_TOKEN_INVALID',
        title: 'QR token invalid',
        detail: 'The QR token cannot be resolved.',
      });
    }
  });
});
