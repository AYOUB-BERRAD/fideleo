import type { Customer, StaffRole } from '@fideleo/domain';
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
const testPrefix = `fid24-api-${randomUUID().slice(0, 8)}`;

class MembershipCustomerSessions implements CustomerSessions {
  constructor(
    private readonly sessions: FakeSessionAuthenticator,
    private readonly customers: Map<string, Customer>,
  ) {}

  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Authentication exchange is outside this Membership test.'));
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

describe('Customer and Staff Membership API', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const customersBySubject = new Map<string, Customer>();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const customerX = randomUUID();
  const customerY = randomUUID();
  let membershipA: string;
  let membershipB: string;
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  async function cleanup(): Promise<void> {
    await ownerPool.query(
      `DELETE FROM membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)
          OR customer_id IN (SELECT id FROM customer WHERE subject LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      'DELETE FROM staff_membership WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)',
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  async function addStaff(token: string, tenantId: string, role: StaffRole): Promise<void> {
    const userId = randomUUID();
    const now = new Date('2026-09-15T09:00:00.000Z');
    const subject = `${testPrefix}-${token}`;
    sessions.register(token, subject, `${role} FID-24`, 'staff');
    await ownerPool.query(
      `INSERT INTO staff_user (
         id, provider, subject, display_name, status, created_at, updated_at
       ) VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, subject, `${role} FID-24`, now],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores,
         created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, $6, NULL)`,
      [randomUUID(), tenantId, userId, role, role === 'OWNER', now],
    );
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = runtimeUrl;
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    await cleanup();
    const now = new Date('2026-09-15T09:00:00.000Z');
    for (const [id, suffix] of [
      [tenantA, 'tenant-a'],
      [tenantB, 'tenant-b'],
    ] as const) {
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `Membership ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, now],
      );
    }
    for (const [id, token] of [
      [customerX, 'customer-x'],
      [customerY, 'customer-y'],
    ] as const) {
      const subject = `${testPrefix}-${token}`;
      const customer: Customer = {
        id,
        provider: 'workos',
        subject,
        verifiedEmail: `${token}@example.test`,
        emailVerifiedAt: now,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
        closedAt: null,
      };
      customersBySubject.set(subject, customer);
      sessions.register(token, subject, token, 'customer');
      await ownerPool.query(
        `INSERT INTO customer (
           id, provider, subject, verified_email, email_verified_at,
           status, created_at, updated_at, closed_at
         ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
        [id, subject, customer.verifiedEmail, now],
      );
    }
    await addStaff('owner-a', tenantA, 'OWNER');
    await addStaff('manager-a', tenantA, 'MANAGER');
    await addStaff('cashier-a', tenantA, 'CASHIER');
    await addStaff('marketing-a', tenantA, 'MARKETING');
    await addStaff('analyst-a', tenantA, 'ANALYST');
    await addStaff('owner-b', tenantB, 'OWNER');

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new MembershipCustomerSessions(sessions, customersBySubject),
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

  it('derives Customer identity from bearer and rejects caller-supplied identity fields', async () => {
    const rejected = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-x'),
      payload: { customerId: customerY },
    });
    expect(rejected.statusCode, rejected.body).toBe(422);

    const joined = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-x'),
      payload: {},
    });
    expect(joined.statusCode, joined.body).toBe(200);
    membershipA = joined.json<{ membershipId: string }>().membershipId;
    const row = await ownerPool.query<{ customer_id: string }>(
      'SELECT customer_id FROM membership WHERE id = $1',
      [membershipA],
    );
    expect(row.rows).toEqual([{ customer_id: customerX }]);
  });

  it('keeps Customer and Staff bearer audiences disjoint', async () => {
    const staffJoin = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('owner-a'),
      payload: {},
    });
    const customerBusiness = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantA}/memberships/${membershipA}`,
      headers: auth('customer-x'),
    });
    expect(staffJoin.statusCode).toBe(401);
    expect(customerBusiness.statusCode).toBe(401);
  });

  it('lists only the connected Customer across tenants with stable pagination', async () => {
    const joinedB = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantB}/memberships`,
      headers: auth('customer-x'),
    });
    membershipB = joinedB.json<{ membershipId: string }>().membershipId;
    await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-y'),
    });

    const first = await server.inject({
      method: 'GET',
      url: '/v1/me/memberships?limit=1',
      headers: auth('customer-x'),
    });
    expect(first.statusCode, first.body).toBe(200);
    const firstPage = first.json<{ items: Array<{ membershipId: string }>; nextCursor: string }>();
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.nextCursor).toBeTruthy();
    const second = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
      headers: auth('customer-x'),
    });
    const ids = [
      ...firstPage.items,
      ...second.json<{ items: Array<{ membershipId: string }> }>().items,
    ].map(({ membershipId }) => membershipId);
    expect(new Set(ids)).toEqual(new Set([membershipA, membershipB]));
  });

  it('exposes only the minimal profile to authorized Staff and isolates tenants', async () => {
    for (const token of ['owner-a', 'manager-a']) {
      const response = await server.inject({
        method: 'GET',
        url: `/v1/tenants/${tenantA}/memberships/${membershipA}`,
        headers: auth(token),
      });
      expect(response.statusCode, `${token}: ${response.body}`).toBe(200);
      expect(response.json()).toMatchObject({
        membershipId: membershipA,
        verifiedEmail: 'customer-x@example.test',
      });
      for (const forbidden of [customerX, `${testPrefix}-customer-x`, 'workos', 'subject']) {
        expect(response.body).not.toContain(forbidden);
      }
    }
    const cashier = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantA}/memberships/${membershipA}`,
      headers: auth('cashier-a'),
    });
    expect(cashier.statusCode, cashier.body).toBe(200);
    expect(cashier.json()).toMatchObject({ membershipId: membershipA, verifiedEmail: null });
    expect(cashier.body).not.toContain('customer-x@example.test');
    for (const token of ['marketing-a', 'analyst-a']) {
      const response = await server.inject({
        method: 'GET',
        url: `/v1/tenants/${tenantA}/memberships/${membershipA}`,
        headers: auth(token),
      });
      expect(response.statusCode).toBe(403);
    }
    const crossTenant = await server.inject({
      method: 'GET',
      url: `/v1/tenants/${tenantB}/memberships/${membershipB}`,
      headers: auth('owner-a'),
    });
    expect(crossTenant.statusCode).toBe(403);
  });

  it('allows only Owner/Manager lifecycle commands and does not bypass suspension by join', async () => {
    const suspend = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships/${membershipA}/suspension`,
      headers: auth('manager-a'),
    });
    expect(suspend.statusCode, suspend.body).toBe(200);
    expect(suspend.json()).toMatchObject({ status: 'SUSPENDED' });

    const repeatedJoin = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-x'),
    });
    expect(repeatedJoin.json()).toMatchObject({ membershipId: membershipA, status: 'SUSPENDED' });

    const cashier = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships/${membershipA}/activation`,
      headers: auth('cashier-a'),
    });
    expect(cashier.statusCode).toBe(403);

    for (const token of ['owner-a', 'manager-a']) {
      const activate = await server.inject({
        method: 'POST',
        url: `/v1/tenants/${tenantA}/memberships/${membershipA}/activation`,
        headers: auth(token),
      });
      expect(activate.statusCode, activate.body).toBe(200);
      expect(activate.json()).toMatchObject({ membershipId: membershipA, status: 'ACTIVE' });
    }
  });

  it('closes one tenant relation only and rejoin preserves its Membership id', async () => {
    const closed = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipA}/closure`,
      headers: auth('customer-x'),
    });
    expect(closed.json()).toMatchObject({ membershipId: membershipA, status: 'CLOSED' });
    const other = await ownerPool.query<{ status: string }>(
      'SELECT status FROM membership WHERE id = $1',
      [membershipB],
    );
    expect(other.rows).toEqual([{ status: 'ACTIVE' }]);

    const businessActivate = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships/${membershipA}/activation`,
      headers: auth('owner-a'),
    });
    expect(businessActivate.statusCode).toBe(409);

    const rejoined = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-x'),
    });
    expect(rejoined.json()).toMatchObject({ membershipId: membershipA, status: 'ACTIVE' });
  });
});
