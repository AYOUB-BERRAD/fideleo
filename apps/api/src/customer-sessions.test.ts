import type { Customer, CustomerRepository } from '@fideleo/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AuthenticationError,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from './authentication';
import {
  CustomerSessionService,
  WorkOsCustomerIdentityProvider,
  type CustomerIdentityProvider,
} from './customer-sessions';

function encodedAccessToken(exp = 1_900_000_000): string {
  return `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.signature`;
}

function workOsClient() {
  return {
    authenticateWithCode: vi.fn().mockResolvedValue({
      user: { id: 'user_01H', email: 'customer@example.test', emailVerified: true },
      accessToken: encodedAccessToken(),
      refreshToken: 'refresh-value',
    }),
    authenticateWithRefreshToken: vi.fn().mockResolvedValue({
      user: { id: 'user_01H', email: 'customer@example.test', emailVerified: true },
      accessToken: encodedAccessToken(),
      refreshToken: 'rotated-value',
    }),
    getUser: vi.fn().mockResolvedValue({
      id: 'user_01H',
      email: 'customer@example.test',
      emailVerified: true,
    }),
    createPasswordReset: vi.fn().mockResolvedValue({}),
    deleteUser: vi.fn().mockResolvedValue(undefined),
  };
}

describe('WorkOS Customer adapter', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('wires one explicit Customer client for confidential PKCE exchange and refresh', async () => {
    vi.stubEnv('WORKOS_API_KEY', 'staff-key');
    const client = workOsClient();
    const createClient = vi.fn().mockReturnValue(client);
    const provider = new WorkOsCustomerIdentityProvider('customer-client', 'customer-key', {
      createClient,
      now: () => new Date('2026-09-14T12:00:00Z'),
    });

    await expect(
      provider.exchangeCode('authorization-code', 'v'.repeat(64)),
    ).resolves.toMatchObject({
      profile: {
        provider: 'workos',
        subject: 'user_01H',
        email: 'customer@example.test',
        emailVerified: true,
      },
    });
    await expect(provider.refresh('customer-refresh-token')).resolves.toMatchObject({
      refreshToken: 'rotated-value',
    });
    await expect(provider.getVerifiedProfile('user_01H')).resolves.toMatchObject({
      subject: 'user_01H',
    });
    await expect(provider.requestPasswordReset('customer@example.test')).resolves.toBeUndefined();
    await expect(provider.eraseIdentity('workos', 'user_01H')).resolves.toBeUndefined();

    expect(createClient).toHaveBeenCalledOnce();
    expect(createClient).toHaveBeenCalledWith({
      clientId: 'customer-client',
      apiKey: 'customer-key',
    });
    expect(createClient).not.toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'staff-key' }));
    expect(client.authenticateWithCode).toHaveBeenCalledWith({
      clientId: 'customer-client',
      code: 'authorization-code',
      codeVerifier: 'v'.repeat(64),
    });
    expect(client.authenticateWithRefreshToken).toHaveBeenCalledWith({
      clientId: 'customer-client',
      refreshToken: 'customer-refresh-token',
    });
    expect(client.getUser).toHaveBeenCalledWith('user_01H');
    expect(client.createPasswordReset).toHaveBeenCalledWith({ email: 'customer@example.test' });
    expect(client.deleteUser).toHaveBeenCalledWith('user_01H');
  });

  it.each(['expired authorization code', 'incorrect PKCE verifier'])(
    'refuses an %s without returning provider details',
    async () => {
      const client = workOsClient();
      client.authenticateWithCode.mockRejectedValue(
        Object.assign(new Error('provider rejection'), { status: 400 }),
      );
      const provider = new WorkOsCustomerIdentityProvider('client_customer', 'server-key', {
        createClient: () => client,
      });
      await expect(provider.exchangeCode('rejected-code', 'v'.repeat(64))).rejects.toEqual(
        new AuthenticationError(
          'SESSION_INVALID',
          'The authorization code or PKCE verifier is invalid or expired.',
        ),
      );
    },
  );

  it.each([
    ['réseau coupé', new Error('fetch failed')],
    ['panne', Object.assign(new Error('down'), { status: 503 })],
    ['quota', Object.assign(new Error('slow'), { status: 429 })],
    ['clé d’API refusée', Object.assign(new Error('key'), { status: 401 })],
  ])('never reports a session as invalid during a provider outage (%s)', async (_name, error) => {
    const client = workOsClient();
    client.authenticateWithCode.mockRejectedValue(error);
    client.authenticateWithRefreshToken.mockRejectedValue(error);
    const provider = new WorkOsCustomerIdentityProvider('client_customer', 'server-key', {
      createClient: () => client,
    });
    await expect(provider.refresh('refresh')).rejects.toMatchObject({
      code: 'IDENTITY_PROVIDER_UNAVAILABLE',
    });
    await expect(provider.exchangeCode('code', 'v'.repeat(64))).rejects.toMatchObject({
      code: 'IDENTITY_PROVIDER_UNAVAILABLE',
    });
    client.authenticateWithRefreshToken.mockRejectedValue(
      Object.assign(new Error('invalid_grant'), { status: 400 }),
    );
    await expect(provider.refresh('refresh')).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  });

  it('refuses an unverified provider coordinate', async () => {
    const client = workOsClient();
    client.authenticateWithCode.mockResolvedValue({
      user: { id: 'user_01H', email: 'unverified@example.test', emailVerified: false },
      accessToken: encodedAccessToken(),
      refreshToken: 'refresh-value',
    });
    const provider = new WorkOsCustomerIdentityProvider('client_customer', 'server-key', {
      createClient: () => client,
    });
    await expect(provider.exchangeCode('authorization-code', 'v'.repeat(64))).rejects.toMatchObject(
      {
        code: 'SESSION_INVALID',
      },
    );
  });

  it('absorbs provider not-found during recovery but surfaces an outage generically', async () => {
    const client = workOsClient();
    const provider = new WorkOsCustomerIdentityProvider('client_customer', 'server-key', {
      createClient: () => client,
    });
    client.createPasswordReset.mockRejectedValueOnce({ status: 404 });
    await expect(provider.requestPasswordReset('unknown@example.test')).resolves.toBeUndefined();
    client.createPasswordReset.mockRejectedValueOnce(new Error('offline'));
    await expect(provider.requestPasswordReset('customer@example.test')).rejects.toMatchObject({
      code: 'IDENTITY_PROVIDER_UNAVAILABLE',
    });
  });

  it('deletes the WorkOS Customer idempotently and surfaces provider failure without PII', async () => {
    const client = workOsClient();
    const provider = new WorkOsCustomerIdentityProvider('client_customer', 'server-key', {
      createClient: () => client,
    });
    client.deleteUser.mockRejectedValueOnce({ statusCode: 404 });
    await expect(provider.eraseIdentity('workos', 'already-deleted')).resolves.toBeUndefined();
    client.deleteUser.mockRejectedValueOnce(new Error('provider offline'));
    await expect(provider.eraseIdentity('workos', 'sensitive-subject')).rejects.toEqual(
      new AuthenticationError(
        'IDENTITY_PROVIDER_UNAVAILABLE',
        'WorkOS could not erase the Customer identity.',
      ),
    );
  });
});

class MemoryRepository implements CustomerRepository {
  private customer: Customer | null = null;
  resolutions = 0;
  async resolve(candidate: Customer) {
    this.resolutions += 1;
    this.customer = this.customer
      ? { ...this.customer, verifiedEmail: candidate.verifiedEmail }
      : candidate;
    return this.customer;
  }
  async findByExternalIdentity() {
    return this.customer;
  }
}

describe('Customer session application boundary', () => {
  it.each([
    ['an expired authorization code', 'exchangeCode'],
    ['an incorrect PKCE verifier', 'exchangeCode'],
    ['an expired refresh session', 'refresh'],
  ] as const)('does not bootstrap a Customer after %s', async (_label, operation) => {
    const sessions: SessionAuthenticator = {
      authenticate: vi.fn(),
      assertActive: vi.fn(),
      revoke: vi.fn(),
    };
    const provider: CustomerIdentityProvider = {
      exchangeCode: vi
        .fn()
        .mockRejectedValue(new AuthenticationError('SESSION_INVALID', 'rejected')),
      refresh: vi.fn().mockRejectedValue(new AuthenticationError('SESSION_INVALID', 'rejected')),
      getVerifiedProfile: vi.fn(),
      requestPasswordReset: vi.fn(),
      eraseIdentity: vi.fn(),
    };
    const repository = new MemoryRepository();
    const service = new CustomerSessionService(sessions, provider, repository);

    if (operation === 'exchangeCode') {
      await expect(service.exchangeCode('rejected-code', 'v'.repeat(64))).rejects.toMatchObject({
        code: 'SESSION_INVALID',
      });
    } else {
      await expect(service.refresh('expired-refresh')).rejects.toMatchObject({
        code: 'SESSION_INVALID',
      });
    }
    expect(repository.resolutions).toBe(0);
  });

  it('rechecks revocation before resolving a bearer identity', async () => {
    const sessions: SessionAuthenticator = {
      authenticate: vi.fn(),
      assertActive: vi
        .fn()
        .mockRejectedValue(new AuthenticationError('SESSION_REVOKED', 'revoked')),
      revoke: vi.fn(),
    };
    const provider: CustomerIdentityProvider = {
      exchangeCode: vi.fn(),
      refresh: vi.fn(),
      getVerifiedProfile: vi.fn(),
      requestPasswordReset: vi.fn(),
      eraseIdentity: vi.fn(),
    };
    const service = new CustomerSessionService(sessions, provider, new MemoryRepository());

    await expect(
      service.current({
        provider: 'workos',
        subject: 'user_01H',
        displayName: 'Customer',
        sessionId: 'session-1',
        sessionAudience: 'customer',
        authenticatedAt: null,
      }),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
    expect(provider.getVerifiedProfile).not.toHaveBeenCalled();
  });

  it('resolves an active Customer bearer globally without Staff or tenant context', async () => {
    const sessions: SessionAuthenticator = {
      authenticate: vi.fn(),
      assertActive: vi.fn().mockResolvedValue(undefined),
      revoke: vi.fn(),
    };
    const provider: CustomerIdentityProvider = {
      exchangeCode: vi.fn(),
      refresh: vi.fn(),
      getVerifiedProfile: vi.fn().mockResolvedValue({
        provider: 'workos',
        subject: 'user_01H',
        email: 'customer@example.test',
        emailVerified: true,
        verifiedAt: new Date('2026-09-14T11:59:00.000Z'),
      }),
      requestPasswordReset: vi.fn(),
      eraseIdentity: vi.fn(),
    };
    const repository = new MemoryRepository();
    const service = new CustomerSessionService(sessions, provider, repository, {
      newId: () => '1d84350f-8923-43c7-a05a-fc74ef579ac9',
      now: () => new Date('2026-09-14T12:00:00.000Z'),
    });
    const identity = {
      provider: 'workos',
      subject: 'user_01H',
      displayName: 'Customer',
      sessionId: 'session-1',
      sessionAudience: 'customer' as const,
      authenticatedAt: null,
    };

    await expect(service.current(identity)).resolves.toMatchObject({
      id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
      subject: 'user_01H',
    });
    expect(sessions.assertActive).toHaveBeenCalledWith(identity);
    expect(repository.resolutions).toBe(1);
  });

  it('rejects a closed Customer operationally but allows sensitive lifecycle completion', async () => {
    const sessions: SessionAuthenticator = {
      authenticate: vi.fn(),
      assertActive: vi.fn().mockResolvedValue(undefined),
      revoke: vi.fn(),
    };
    const provider: CustomerIdentityProvider = {
      exchangeCode: vi.fn(),
      refresh: vi.fn(),
      getVerifiedProfile: vi.fn().mockResolvedValue({
        provider: 'workos',
        subject: 'closed-user',
        email: 'closed@example.test',
        emailVerified: true,
        verifiedAt: new Date('2026-09-14T11:59:00.000Z'),
      }),
      requestPasswordReset: vi.fn(),
      eraseIdentity: vi.fn(),
    };
    const repository = new MemoryRepository();
    await repository.resolve({
      id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
      provider: 'workos',
      subject: 'closed-user',
      verifiedEmail: 'closed@example.test',
      emailVerifiedAt: new Date('2026-09-14T11:59:00.000Z'),
      status: 'CLOSED',
      createdAt: new Date('2026-09-14T11:00:00.000Z'),
      updatedAt: new Date('2026-09-14T12:00:00.000Z'),
      closedAt: new Date('2026-09-14T12:00:00.000Z'),
    });
    const service = new CustomerSessionService(sessions, provider, repository);
    const identity: AuthenticatedIdentity = {
      provider: 'workos',
      subject: 'closed-user',
      displayName: 'Closed',
      sessionId: 'session-closed',
      sessionAudience: 'customer',
      authenticatedAt: null,
    };
    await expect(service.current(identity)).rejects.toMatchObject({ code: 'CUSTOMER_CLOSED' });
    await expect(service.current(identity, { allowClosed: true })).resolves.toMatchObject({
      status: 'CLOSED',
    });
  });
});
