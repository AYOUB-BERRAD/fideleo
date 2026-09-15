import type { Customer } from '@fideleo/domain';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import { AuthenticationError, type AuthenticatedIdentity } from './authentication';
import type { CustomerAuthenticationResult, CustomerSessions } from './customer-sessions';

const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'customer-subject',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: new Date('2026-09-14T11:00:00.000Z'),
  status: 'ACTIVE',
  createdAt: new Date('2026-09-14T11:00:00.000Z'),
  updatedAt: new Date('2026-09-14T11:00:00.000Z'),
  closedAt: null,
};

class FakeCustomerSessions implements CustomerSessions {
  readonly recovered = vi.fn<(email: string) => Promise<void>>().mockResolvedValue(undefined);
  readonly currentIdentities: AuthenticatedIdentity[] = [];

  constructor(private readonly sessions: FakeSessionAuthenticator) {}

  async exchangeCode(code: string, codeVerifier: string): Promise<CustomerAuthenticationResult> {
    if (code === 'expired-code' || codeVerifier.length < 43) {
      throw new AuthenticationError(
        'SESSION_INVALID',
        'The authorization code or PKCE verifier is invalid or expired.',
      );
    }
    return {
      customer,
      accessToken: 'fixture-access-token',
      refreshToken: 'fixture-refresh-token',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    };
  }

  async refresh(): Promise<CustomerAuthenticationResult> {
    throw new AuthenticationError('SESSION_INVALID', 'The refresh session is invalid or expired.');
  }

  async current(identity: AuthenticatedIdentity): Promise<Customer> {
    await this.sessions.assertActive(identity);
    this.currentIdentities.push(identity);
    return customer;
  }

  recover(email: string): Promise<void> {
    return this.recovered(email);
  }

  eraseIdentity(): Promise<void> {
    return Promise.resolve();
  }
}

describe('Customer session API security', () => {
  const sessions = new FakeSessionAuthenticator();
  const customers = new FakeCustomerSessions(sessions);
  let server: FastifyInstance;
  let closeApplication: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    sessions.register('customer-token', customer.subject, 'Customer', 'customer');
    sessions.register('staff-token', 'staff-subject', 'Staff', 'staff');
    sessions.register('revoked-customer-token', customer.subject, 'Customer', 'customer');
    sessions.revokeToken('revoked-customer-token');
    const application = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: customers,
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => closeApplication());

  it('returns the minimal global Customer for a valid Customer bearer', async () => {
    const response = await server.inject({
      method: 'GET',
      url: '/v1/customer/session',
      headers: { authorization: 'Bearer customer-token' },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      customer: {
        id: customer.id,
        verifiedEmail: customer.verifiedEmail,
        status: 'ACTIVE',
      },
    });
    expect(response.body).not.toContain(customer.subject);
  });

  it('rejects a missing, invalid, or revoked Customer bearer', async () => {
    for (const authorization of [
      undefined,
      'Bearer unknown-token',
      'Bearer revoked-customer-token',
    ]) {
      const response = await server.inject({
        method: 'GET',
        url: '/v1/customer/session',
        headers: authorization ? { authorization } : {},
      });
      expect(response.statusCode, response.body).toBe(401);
    }
  });

  it('never turns Staff into Customer or Customer into Staff authority implicitly', async () => {
    const staffToCustomer = await server.inject({
      method: 'GET',
      url: '/v1/customer/session',
      headers: { authorization: 'Bearer staff-token' },
    });
    const customerToStaff = await server.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: {
        authorization: 'Bearer customer-token',
        'content-type': 'application/json',
      },
      payload: {},
    });

    expect(staffToCustomer.statusCode, staffToCustomer.body).toBe(401);
    expect(customerToStaff.statusCode, customerToStaff.body).toBe(401);
    expect(customers.currentIdentities).toHaveLength(1);
  });

  it('keeps explicit public recovery open while business routes remain deny-by-default', async () => {
    const recovery = await server.inject({
      method: 'POST',
      url: '/v1/auth/customer/recovery',
      payload: { email: 'customer@example.test' },
    });
    const business = await server.inject({ method: 'POST', url: '/v1/tenants', payload: {} });

    expect(recovery.statusCode, recovery.body).toBe(202);
    expect(recovery.json()).toEqual({ status: 'accepted' });
    expect(business.statusCode, business.body).toBe(401);
  });

  it('returns identical recovery status and body for existing and unknown addresses', async () => {
    const responses = await Promise.all(
      ['customer@example.test', 'unknown@example.test'].map((email) =>
        server.inject({
          method: 'POST',
          url: '/v1/auth/customer/recovery',
          payload: { email },
        }),
      ),
    );

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([202, 202]);
    expect(responses[0]?.body).toBe(responses[1]?.body);
    expect(responses[0]?.json()).toEqual({ status: 'accepted' });
  });

  it('does not echo rejected codes, verifiers, provider IDs, or server credentials', async () => {
    const verifier = 'v'.repeat(64);
    const response = await server.inject({
      method: 'POST',
      url: '/v1/auth/customer/exchange',
      payload: { code: 'expired-code', codeVerifier: verifier },
    });

    expect(response.statusCode, response.body).toBe(401);
    for (const secret of ['expired-code', verifier, customer.subject, 'fixture-refresh-token']) {
      expect(response.body).not.toContain(secret);
    }
  });

  it('marks successful token responses as non-cacheable', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/v1/auth/customer/exchange',
      payload: { code: 'valid-code', codeVerifier: 'v'.repeat(64) },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.pragma).toBe('no-cache');
  });
});
