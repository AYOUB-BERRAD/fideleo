import type { WorkOsEnvironment } from '@fideleo/config';
import { errors } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import {
  AuthenticationError,
  issuerCandidates,
  WorkOsSessionAuthenticator,
} from './authentication';

const environment: WorkOsEnvironment = {
  WORKOS_API_KEY: 'sk_test',
  WORKOS_CLIENT_ID: 'client_test',
  WORKOS_CUSTOMER_API_KEY: 'sk_customer_test',
  WORKOS_CUSTOMER_CLIENT_ID: 'client_customer_test',
  WORKOS_AUTHKIT_ISSUER: 'https://api.workos.com',
};

function adapter(
  payload: Record<string, unknown>,
  sessions = [{ id: 'session-1', status: 'active' }],
) {
  const client = {
    listSessions: vi.fn().mockResolvedValue({ data: sessions }),
    revokeSession: vi.fn().mockResolvedValue(undefined),
    getJwksUrl: vi.fn().mockReturnValue('https://api.workos.com/sso/jwks/client_test'),
  };
  return {
    client,
    authenticator: new WorkOsSessionAuthenticator(environment, {
      sessions: client,
      verifyToken: vi.fn().mockResolvedValue({ exp: 1_900_000_000, ...payload }),
    }),
  };
}

describe('WorkOS AuthKit session adapter', () => {
  it('maps only a valid user token for the configured client', async () => {
    const { authenticator } = adapter({
      sub: 'user-1',
      sid: 'session-1',
      client_id: 'client_test',
      name: 'Mahir',
      auth_time: 1_789_377_600,
    });
    await expect(authenticator.authenticate('Bearer signed.jwt.token')).resolves.toMatchObject({
      provider: 'workos',
      subject: 'user-1',
      displayName: 'Mahir',
      sessionId: 'session-1',
      sessionAudience: 'staff',
    });
  });

  it.each([
    [undefined, 'AUTHENTICATION_REQUIRED'],
    ['Basic credentials', 'AUTHENTICATION_REQUIRED'],
  ])('rejects a missing bearer token', async (header, code) => {
    const { authenticator } = adapter({});
    await expect(authenticator.authenticate(header)).rejects.toMatchObject({ code });
  });

  it('rejects WorkOS organization roles, impersonation, and agent tokens as authority', async () => {
    for (const extra of [
      { client_id: 'another-client' },
      { client_id: 'client_test', act: { sub: 'admin' } },
      { client_id: 'client_test', sub_profile: 'ai_agent' },
      { client_id: 'client_test', exp: undefined },
    ]) {
      const { authenticator } = adapter({ sub: 'user-1', sid: 'session-1', ...extra });
      await expect(authenticator.authenticate('Bearer token')).rejects.toMatchObject({
        code: 'SESSION_INVALID',
      });
    }
  });

  it('keeps Staff and Customer application audiences separate in both directions', async () => {
    const { authenticator: customerAuthenticator } = adapter({
      sub: 'user-1',
      sid: 'session-1',
      client_id: 'client_customer_test',
    });
    await expect(customerAuthenticator.authenticate('Bearer token', 'staff')).rejects.toMatchObject(
      {
        code: 'SESSION_INVALID',
      },
    );
    await expect(
      customerAuthenticator.authenticate('Bearer token', 'customer'),
    ).resolves.toMatchObject({ subject: 'user-1', sessionAudience: 'customer' });

    const { authenticator: staffAuthenticator } = adapter({
      sub: 'user-1',
      sid: 'session-1',
      client_id: 'client_test',
    });
    await expect(staffAuthenticator.authenticate('Bearer token', 'customer')).rejects.toMatchObject(
      {
        code: 'SESSION_INVALID',
      },
    );
    await expect(staffAuthenticator.authenticate('Bearer token', 'staff')).resolves.toMatchObject({
      subject: 'user-1',
      sessionAudience: 'staff',
    });
  });

  it('checks and revokes Customer sessions through the dedicated application adapter', async () => {
    const staffClient = adapter({}).client;
    const customerClient = adapter({}).client;
    customerClient.listSessions.mockResolvedValue({
      data: [{ id: 'customer-session-1', status: 'active' }],
    });
    const authenticator = new WorkOsSessionAuthenticator(environment, {
      sessions: staffClient,
      customerSessions: customerClient,
      verifyToken: vi.fn().mockResolvedValue({
        sub: 'customer-1',
        sid: 'customer-session-1',
        client_id: 'client_customer_test',
        exp: 1_900_000_000,
      }),
    });

    const identity = await authenticator.authenticate('Bearer customer-token', 'customer');
    await authenticator.assertActive(identity);
    await authenticator.revoke(identity);

    expect(staffClient.listSessions).not.toHaveBeenCalled();
    expect(customerClient.listSessions).toHaveBeenCalledWith('customer-1', { limit: 100 });
    expect(customerClient.revokeSession).toHaveBeenCalledWith({ sessionId: 'customer-session-1' });
  });

  it('tells an unreachable WorkOS key source from an invalid token (FID-103)', async () => {
    const outcome = (failure: Error) =>
      new WorkOsSessionAuthenticator(environment, {
        sessions: adapter({}).client,
        verifyToken: vi.fn().mockRejectedValue(failure),
      }).authenticate('Bearer token', 'either');
    for (const failure of [
      new TypeError('fetch failed'),
      new errors.JWKSTimeout(),
      new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'),
    ])
      await expect(outcome(failure)).rejects.toMatchObject({
        code: 'IDENTITY_PROVIDER_UNAVAILABLE',
      });
    for (const failure of [
      new errors.JWSSignatureVerificationFailed(),
      new errors.JWKSNoMatchingKey(),
      new errors.JWSInvalid('Invalid Compact JWS'),
    ])
      await expect(outcome(failure)).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  });

  it('rejects an explicitly expired JWT payload', async () => {
    const { authenticator } = adapter({
      sub: 'user-1',
      sid: 'session-1',
      client_id: 'client_test',
      exp: 1,
    });
    await expect(authenticator.authenticate('Bearer token')).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });
  });

  it('rechecks sensitive commands against the active WorkOS session list', async () => {
    const { authenticator } = adapter(
      { sub: 'user-1', sid: 'session-1', client_id: 'client_test' },
      [{ id: 'session-1', status: 'revoked' }],
    );
    const identity = await authenticator.authenticate('Bearer token');
    await expect(authenticator.assertActive(identity)).rejects.toEqual(
      new AuthenticationError('SESSION_REVOKED', 'The WorkOS AuthKit session is revoked.'),
    );
  });

  it('revokes the current WorkOS session without exposing provider types', async () => {
    const { authenticator, client } = adapter({
      sub: 'user-1',
      sid: 'session-1',
      client_id: 'client_test',
    });
    const identity = await authenticator.authenticate('Bearer token');
    await authenticator.revoke(identity);
    expect(client.revokeSession).toHaveBeenCalledWith({ sessionId: 'session-1' });
  });
});

describe('AuthKit issuer candidates', () => {
  it('accepts the per-application issuer WorkOS uses by default', () => {
    expect(issuerCandidates('https://api.workos.com', 'client_staff')).toEqual([
      'https://api.workos.com',
      'https://api.workos.com/',
      'https://api.workos.com/user_management/client_staff',
    ]);
  });

  it('keeps an explicit per-application issuer as configured', () => {
    expect(
      issuerCandidates('https://api.workos.com/user_management/client_staff/', 'client_customer'),
    ).toEqual([
      'https://api.workos.com/user_management/client_staff',
      'https://api.workos.com/user_management/client_staff/',
    ]);
  });
});
