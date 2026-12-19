import type { Customer } from '@fideleo/domain';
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
const testPrefix = `fid25-api-${randomUUID().slice(0, 8)}`;

class ConsentCustomerSessions implements CustomerSessions {
  constructor(
    private readonly sessions: FakeSessionAuthenticator,
    private readonly customers: Map<string, Customer>,
  ) {}

  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Authentication exchange is outside this consent test.'));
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

describe('Customer marketing consent API', () => {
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
      `DELETE FROM consent_decision
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query(
      `DELETE FROM membership
       WHERE tenant_id IN (SELECT id FROM tenant WHERE slug LIKE $1)
          OR customer_id IN (SELECT id FROM customer WHERE subject LIKE $1)`,
      [`${testPrefix}%`],
    );
    await ownerPool.query('DELETE FROM tenant WHERE slug LIKE $1', [`${testPrefix}%`]);
    await ownerPool.query('DELETE FROM customer WHERE subject LIKE $1', [`${testPrefix}%`]);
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
        [id, `Consent ${suffix}`, `${testPrefix}-${suffix}`, { primaryColor: '#123ABC' }, now],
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
    sessions.register('staff', `${testPrefix}-staff`, 'Staff', 'staff');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new ConsentCustomerSessions(sessions, customersBySubject),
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

  it('serves the current consent policy from the domain without a client-owned version', async () => {
    const response = await server.inject({
      method: 'GET',
      url: '/v1/me/consent-policies',
      headers: auth('customer-x'),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          channel: 'EMAIL',
          version: 'email-marketing-v1',
          text: 'J’accepte de recevoir par e-mail les communications marketing de ce commerçant.',
        },
      ],
    });
  });

  it('allows Membership join and ACTIVE listing despite explicit marketing denial', async () => {
    const joined = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-x'),
      payload: {},
    });
    expect(joined.statusCode, joined.body).toBe(200);
    membershipA = joined.json<{ membershipId: string }>().membershipId;

    const denied = await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: { decision: 'DENIED', policyVersion: 'email-marketing-v1' },
    });
    expect(denied.statusCode, denied.body).toBe(200);
    expect(denied.json()).toMatchObject({ channel: 'EMAIL', decision: 'DENIED' });

    const memberships = await server.inject({
      method: 'GET',
      url: '/v1/me/memberships',
      headers: auth('customer-x'),
    });
    expect(
      memberships.json<{ items: Array<{ membershipId: string; status: string }> }>().items,
    ).toContainEqual(expect.objectContaining({ membershipId: membershipA, status: 'ACTIVE' }));
    const current = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipA}/consents`,
      headers: auth('customer-x'),
    });
    expect(current.json()).toEqual({
      items: [expect.objectContaining({ channel: 'EMAIL', decision: 'DENIED' })],
    });
  });

  it('keeps Tenant A DENIED and Tenant B GRANTED for the same Customer', async () => {
    const joined = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantB}/memberships`,
      headers: auth('customer-x'),
    });
    membershipB = joined.json<{ membershipId: string }>().membershipId;
    await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipB}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: { decision: 'GRANTED', policyVersion: 'email-marketing-v1' },
    });
    const [currentA, currentB] = await Promise.all(
      [membershipA, membershipB].map((membershipId) =>
        server.inject({
          method: 'GET',
          url: `/v1/me/memberships/${membershipId}/consents`,
          headers: auth('customer-x'),
        }),
      ),
    );
    expect(currentA!.json<{ items: Array<{ decision: string }> }>().items[0]?.decision).toBe(
      'DENIED',
    );
    expect(currentB!.json<{ items: Array<{ decision: string }> }>().items[0]?.decision).toBe(
      'GRANTED',
    );
  });

  it('saves a birthday only with WALLET consent and only for the own Membership (FID-88)', async () => {
    const url = `/v1/me/memberships/${membershipB}/birthday`;
    const put = (token: string, payload: Record<string, unknown>, target = url) =>
      server.inject({ method: 'PUT', url: target, headers: auth(token), payload });

    const withoutConsent = await put('customer-x', { month: 3, day: 14 });
    expect(withoutConsent.statusCode, withoutConsent.body).toBe(409);
    expect(withoutConsent.json()).toMatchObject({ code: 'BIRTHDAY_CONSENT_REQUIRED' });

    const granted = await put(
      'customer-x',
      { decision: 'GRANTED', policyVersion: 'wallet-marketing-v1' },
      `/v1/me/memberships/${membershipB}/wallet-consent`,
    );
    expect(granted.statusCode, granted.body).toBe(200);
    expect(granted.json()).toMatchObject({
      decision: 'GRANTED',
      policyVersion: 'wallet-marketing-v1',
    });
    // Contrat v1 : la liste des consentements et la route générique restent sur EMAIL.
    const listed = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipB}/consents`,
      headers: auth('customer-x'),
    });
    expect(
      listed.json<{ items: { channel: string }[] }>().items.map((item) => item.channel),
    ).toEqual(['EMAIL']);
    expect(
      (
        await put(
          'customer-x',
          { decision: 'GRANTED', policyVersion: 'wallet-marketing-v1' },
          `/v1/me/memberships/${membershipB}/consents/WALLET`,
        )
      ).statusCode,
    ).toBe(422);

    const saved = await put('customer-x', { month: 3, day: 14 });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ month: 3, day: 14 });

    expect((await put('customer-y', { month: 3, day: 14 })).json()).toMatchObject({
      code: 'MEMBERSHIP_NOT_FOUND',
    });
    for (const payload of [{ month: 2, day: 30 }, { month: 13, day: 1 }, { month: 3 }]) {
      const invalid = await put('customer-x', payload);
      expect(invalid.statusCode).toBe(422);
      expect(invalid.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect((await put('staff', { month: 3, day: 14 })).statusCode).toBe(401);

    const withdrawn = await put(
      'customer-x',
      { decision: 'DENIED', policyVersion: 'wallet-marketing-v1' },
      `/v1/me/memberships/${membershipB}/wallet-consent`,
    );
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    const stored = await ownerPool.query(
      'SELECT 1 FROM membership_birthday WHERE membership_id = $1',
      [membershipB],
    );
    expect(stored.rowCount).toBe(0);
  });

  it('rejects another Customer, Staff bearer, privileged fields, and stale policy versions', async () => {
    const otherCustomer = await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-y'),
      payload: { decision: 'GRANTED', policyVersion: 'email-marketing-v1' },
    });
    expect(otherCustomer.statusCode).toBe(404);
    for (const method of ['GET', 'PUT'] as const) {
      const staff = await server.inject({
        method,
        url:
          method === 'GET'
            ? `/v1/me/memberships/${membershipA}/consents`
            : `/v1/me/memberships/${membershipA}/consents/EMAIL`,
        headers: auth('staff'),
        payload:
          method === 'PUT'
            ? { decision: 'GRANTED', policyVersion: 'email-marketing-v1' }
            : undefined,
      });
      expect(staff.statusCode).toBe(401);
    }
    const privileged = await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: {
        decision: 'GRANTED',
        policyVersion: 'email-marketing-v1',
        source: 'BUSINESS_ASSISTED',
      },
    });
    expect(privileged.statusCode).toBe(422);
    const stale = await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: { decision: 'GRANTED', policyVersion: 'email-marketing-v0' },
    });
    expect(stale.statusCode).toBe(409);
  });

  it('makes withdrawal current, retains exact server audit text, and keeps history after closure', async () => {
    await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: { decision: 'GRANTED', policyVersion: 'email-marketing-v1' },
    });
    await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: { decision: 'DENIED', policyVersion: 'email-marketing-v1' },
    });
    const current = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipA}/consents`,
      headers: auth('customer-x'),
    });
    expect(current.json<{ items: Array<{ decision: string }> }>().items[0]?.decision).toBe(
      'DENIED',
    );

    const closed = await server.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipA}/closure`,
      headers: auth('customer-x'),
    });
    expect(closed.json()).toMatchObject({ membershipId: membershipA, status: 'CLOSED' });
    const rejected = await server.inject({
      method: 'PUT',
      url: `/v1/me/memberships/${membershipA}/consents/EMAIL`,
      headers: auth('customer-x'),
      payload: { decision: 'GRANTED', policyVersion: 'email-marketing-v1' },
    });
    expect(rejected.statusCode).toBe(409);
    const retained = await server.inject({
      method: 'GET',
      url: `/v1/me/memberships/${membershipA}/consents`,
      headers: auth('customer-x'),
    });
    expect(retained.json<{ items: Array<{ decision: string }> }>().items[0]?.decision).toBe(
      'DENIED',
    );

    const audit = await ownerPool.query<{
      collection_source: string;
      policy_text: string;
      count: string;
    }>(
      `SELECT min(collection_source) AS collection_source,
              min(policy_text) AS policy_text, count(*) AS count
       FROM consent_decision WHERE membership_id = $1`,
      [membershipA],
    );
    expect(audit.rows[0]).toEqual({
      collection_source: 'CUSTOMER_APP',
      policy_text:
        'J’accepte de recevoir par e-mail les communications marketing de ce commerçant.',
      count: '3',
    });

    const rejoined = await server.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantA}/memberships`,
      headers: auth('customer-x'),
      payload: {},
    });
    expect(rejoined.json()).toMatchObject({ membershipId: membershipA, status: 'ACTIVE' });
  });
});
