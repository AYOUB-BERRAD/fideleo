import {
  AuthenticationError,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from '../src/authentication';

export class FakeSessionAuthenticator implements SessionAuthenticator {
  private readonly identities = new Map<string, AuthenticatedIdentity>();
  private readonly revokedSessions = new Set<string>();

  register(token: string, subject: string, displayName = subject): AuthenticatedIdentity {
    const identity = {
      provider: 'workos',
      subject,
      displayName,
      sessionId: `session:${token}`,
      authenticatedAt: new Date('2026-09-14T09:00:00Z'),
    };
    this.identities.set(token, identity);
    return identity;
  }

  revokeToken(token: string): void {
    const identity = this.identities.get(token);
    if (identity) this.revokedSessions.add(identity.sessionId);
  }

  restoreToken(token: string): void {
    const identity = this.identities.get(token);
    if (identity) this.revokedSessions.delete(identity.sessionId);
  }

  async authenticate(authorizationHeader: string | undefined): Promise<AuthenticatedIdentity> {
    const match = /^Bearer ([^\s]+)$/u.exec(authorizationHeader ?? '');
    const identity = match?.[1] ? this.identities.get(match[1]) : undefined;
    if (!identity)
      throw new AuthenticationError('AUTHENTICATION_REQUIRED', 'Authentication is required.');
    return identity;
  }

  async assertActive(identity: AuthenticatedIdentity): Promise<void> {
    if (this.revokedSessions.has(identity.sessionId))
      throw new AuthenticationError('SESSION_REVOKED', 'The session is revoked.');
  }

  async revoke(identity: AuthenticatedIdentity): Promise<void> {
    this.revokedSessions.add(identity.sessionId);
  }
}
