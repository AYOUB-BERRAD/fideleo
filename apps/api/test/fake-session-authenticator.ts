import {
  AuthenticationError,
  type AuthenticatedIdentity,
  type SessionAudience,
  type SessionAuthenticator,
} from '../src/authentication';

export class FakeSessionAuthenticator implements SessionAuthenticator {
  private readonly identities = new Map<
    string,
    { audience: Exclude<SessionAudience, 'either'>; identity: AuthenticatedIdentity }
  >();
  private readonly revokedSessions = new Set<string>();

  register(
    token: string,
    subject: string,
    displayName = subject,
    audience: Exclude<SessionAudience, 'either'> = 'staff',
  ): AuthenticatedIdentity {
    const identity = {
      provider: 'workos',
      subject,
      displayName,
      sessionId: `session:${token}`,
      sessionAudience: audience,
      authenticatedAt: new Date('2026-09-14T09:00:00Z'),
    };
    this.identities.set(token, { audience, identity });
    return identity;
  }

  revokeToken(token: string): void {
    const entry = this.identities.get(token);
    if (entry) this.revokedSessions.add(entry.identity.sessionId);
  }

  restoreToken(token: string): void {
    const entry = this.identities.get(token);
    if (entry) this.revokedSessions.delete(entry.identity.sessionId);
  }

  async authenticate(
    authorizationHeader: string | undefined,
    audience: SessionAudience = 'staff',
  ): Promise<AuthenticatedIdentity> {
    const match = /^Bearer ([^\s]+)$/u.exec(authorizationHeader ?? '');
    const entry = match?.[1] ? this.identities.get(match[1]) : undefined;
    if (!entry || (audience !== 'either' && audience !== entry.audience))
      throw new AuthenticationError('AUTHENTICATION_REQUIRED', 'Authentication is required.');
    return entry.identity;
  }

  async assertActive(identity: AuthenticatedIdentity): Promise<void> {
    if (this.revokedSessions.has(identity.sessionId))
      throw new AuthenticationError('SESSION_REVOKED', 'The session is revoked.');
  }

  async revoke(identity: AuthenticatedIdentity): Promise<void> {
    this.revokedSessions.add(identity.sessionId);
  }
}
