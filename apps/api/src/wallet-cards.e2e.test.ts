import type { Customer, StaffMembershipStatus, StaffRole } from '@fideleo/domain';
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
const testPrefix = `fid78-api-${randomUUID().slice(0, 8)}`;

class WalletCustomerSessions implements CustomerSessions {
  constructor(
    private readonly sessions: FakeSessionAuthenticator,
    private readonly customers: Map<string, Customer>,
  ) {}

  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Authentication exchange is outside this wallet card test.'));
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

describe('Customer Wallet card issuance and Business card resolution API (FID-78)', () => {
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const sessions = new FakeSessionAuthenticator();
  const customers = new Map<string, Customer>();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const storeA = randomUUID();
  const storeA2 = randomUUID();
  const storeB = randomUUID();
  const customerX = randomUUID();
  const customerY = randomUUID();
  const membershipXA = randomUUID();
  const membershipXB = randomUUID();
  const membershipYSuspended = randomUUID();
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  async function cleanup(): Promise<void> {
    const tenants = 'SELECT id FROM tenant WHERE slug LIKE $1';
    for (const table of [
      'wallet_card_resolution',
      'wallet_card',
      'wallet_card_revision',
      'membership',
      'staff_store_scope',
      'staff_membership',
      'store',
    ])
      await ownerPool.query(`DELETE FROM ${table} WHERE tenant_id IN (${tenants})`, [
        `${testPrefix}%`,
      ]);
    await ownerPool.query('DELETE FROM staff_user WHERE subject LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
  }

  async function addStaff(
    token: string,
    tenantId: string,
    role: StaffRole,
    options: { stores?: string[]; membershipStatus?: StaffMembershipStatus } = {},
  ): Promise<void> {
    const userId = randomUUID();
    const membershipId = randomUUID();
    const createdAt = new Date();
    const subject = `${testPrefix}-${token}`;
    const membershipStatus = options.membershipStatus ?? 'ACTIVE';
    sessions.register(token, subject, `${role} FID-78`, 'staff');
    await ownerPool.query(
      `INSERT INTO staff_user (id, provider, subject, display_name, status, created_at, updated_at)
       VALUES ($1, 'workos', $2, $3, 'ACTIVE', $4, $4)`,
      [userId, subject, `${role} FID-78`, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO staff_membership (
         id, tenant_id, staff_user_id, role, status, all_stores, created_at, updated_at, revoked_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, NULL)`,
      [membershipId, tenantId, userId, role, membershipStatus, role === 'OWNER', createdAt],
    );
    for (const storeId of options.stores ?? [])
      await ownerPool.query(
        `INSERT INTO staff_store_scope (id, tenant_id, staff_membership_id, store_id, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [randomUUID(), tenantId, membershipId, storeId, createdAt],
      );
  }

  function issue(customerToken: string, membershipId: string) {
    return server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipId}/wallet-card`,
      headers: auth(customerToken),
    });
  }

  function resolve(staffToken: string, code: string, tenantId = tenantA, storeId = storeA) {
    return server.inject({
      method: 'POST',
      url: '/v1/business/wallet-card-resolutions',
      headers: auth(staffToken),
      payload: { code, tenantId, storeId },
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
    ] as const)
      await ownerPool.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-78 ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, createdAt],
      );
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
    ] as const)
      await ownerPool.query(
        `INSERT INTO store (
           id, tenant_id, name, code, timezone, status, hours, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, 'UTC', 'ACTIVE', $5, $6, $6)`,
        [id, tenantId, `FID-78 ${code}`, code, hours, createdAt],
      );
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
      [membershipXA, tenantA, customerX, 'ACTIVE'],
      [membershipXB, tenantB, customerX, 'ACTIVE'],
      [membershipYSuspended, tenantA, customerY, 'SUSPENDED'],
    ] as const)
      await ownerPool.query(
        `INSERT INTO membership (
           id, tenant_id, customer_id, status, created_at, updated_at,
           suspended_at, closed_at, reactivated_at
         ) VALUES ($1, $2, $3, $4, $5, $5, $6, NULL, NULL)`,
        [id, tenantId, customerId, status, createdAt, status === 'SUSPENDED' ? createdAt : null],
      );
    await addStaff('owner-a', tenantA, 'OWNER');
    await addStaff('owner-b', tenantB, 'OWNER');
    await addStaff('cashier-a', tenantA, 'CASHIER', { stores: [storeA] });
    await addStaff('marketing-a', tenantA, 'MARKETING', { stores: [storeA] });
    await addStaff('suspended-a', tenantA, 'CASHIER', {
      stores: [storeA],
      membershipStatus: 'SUSPENDED',
    });

    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new WalletCustomerSessions(sessions, customers),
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

  it('issues a card code once and lets a cashier read it at every visit', async () => {
    const issued = await issue('customer-x', membershipXA);
    expect(issued.statusCode, issued.body).toBe(201);
    const body = issued.json<{
      code: string;
      issuedAt: string;
      googleWalletSaveUrl: null;
      appleWalletSaveUrl: null;
    }>();
    expect(Object.keys(body).sort()).toEqual([
      'appleWalletSaveUrl',
      'code',
      'googleWalletSaveUrl',
      'issuedAt',
    ]);
    expect(body.appleWalletSaveUrl).toBeNull();
    // Google Wallet n'est pas configuré dans les tests : aucun lien.
    expect(body.googleWalletSaveUrl).toBeNull();
    expect(body.code).toMatch(/^FDC1-[A-Z2-7]{26}$/u);
    expect(issued.body).not.toContain(customerX);

    for (const staff of ['cashier-a', 'owner-a']) {
      const read = await resolve(staff, body.code);
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json()).toMatchObject({ membershipId: membershipXA, membershipStatus: 'ACTIVE' });
      expect(Object.keys(read.json()).sort()).toEqual([
        'expiresAt',
        'membershipId',
        'membershipStatus',
        'resolutionId',
      ]);
    }
    // Saisie manuelle tolérée : minuscules et espaces autour.
    const typed = await resolve('cashier-a', `  ${body.code.toLowerCase()} `);
    expect(typed.statusCode, typed.body).toBe(200);
  });

  it('rotates on reissue and stops resolving after revocation', async () => {
    const first = (await issue('customer-x', membershipXA)).json<{ code: string }>().code;
    const second = (await issue('customer-x', membershipXA)).json<{ code: string }>().code;
    expect((await resolve('cashier-a', first)).json()).toMatchObject({
      code: 'WALLET_CARD_CODE_INVALID',
    });
    expect((await resolve('cashier-a', second)).statusCode).toBe(200);

    const revoked = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipXA}/wallet-card/revocation`,
      headers: auth('customer-x'),
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json()).toEqual({ revokedCount: 1 });
    const again = await resolve('cashier-a', second);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'WALLET_CARD_CODE_INVALID' });
  });

  it("hides another Customer's Membership and refuses inactive Memberships", async () => {
    const foreign = await issue('customer-y', membershipXA);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toMatchObject({ code: 'MEMBERSHIP_NOT_FOUND' });
    const inactive = await issue('customer-y', membershipYSuspended);
    expect(inactive.statusCode).toBe(409);
    expect(inactive.json()).toMatchObject({ code: 'WALLET_CARD_MEMBERSHIP_INACTIVE' });
    const malformed = await issue('customer-x', 'not-a-uuid');
    expect(malformed.statusCode).toBe(422);
  });

  it('never resolves a card from another tenant and enforces staff scope', async () => {
    const code = (await issue('customer-x', membershipXB)).json<{ code: string }>().code;
    const elsewhere = await resolve('owner-a', code);
    expect(elsewhere.statusCode).toBe(409);
    expect(elsewhere.json()).toMatchObject({ code: 'WALLET_CARD_CODE_INVALID' });
    expect((await resolve('owner-b', code, tenantB, storeB)).statusCode).toBe(200);

    const own = (await issue('customer-x', membershipXA)).json<{ code: string }>().code;
    expect((await resolve('cashier-a', own, tenantA, storeA2)).statusCode).toBe(403);
    expect((await resolve('marketing-a', own)).statusCode).toBe(403);
    expect((await resolve('suspended-a', own)).statusCode).toBe(403);
    expect((await resolve('owner-b', own, tenantA, storeA)).statusCode).toBe(403);
  });

  it('keeps Customer and Staff audiences disjoint and validates payloads', async () => {
    expect((await issue('owner-a', membershipXA)).statusCode).toBe(401);
    expect((await resolve('customer-x', `FDC1-${'A'.repeat(26)}`)).statusCode).toBe(401);
    const anonymous = await server.inject({
      method: 'POST',
      url: '/v1/business/wallet-card-resolutions',
      payload: { code: `FDC1-${'A'.repeat(26)}`, tenantId: tenantA, storeId: storeA },
    });
    expect(anonymous.statusCode).toBe(401);
    const malformed = await resolve('cashier-a', 'FDC1-1234');
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
