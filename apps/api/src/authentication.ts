import { parseWorkOsEnvironment, type WorkOsEnvironment } from '@fideleo/config';
import type { ExternalStaffIdentity } from '@fideleo/domain';
import {
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import type { FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { problem, requestId } from './problem';

export interface AuthenticatedIdentity extends ExternalStaffIdentity {
  sessionId: string;
  authenticatedAt: Date | null;
}

export class AuthenticationError extends Error {
  constructor(
    readonly code:
      | 'AUTHENTICATION_REQUIRED'
      | 'SESSION_INVALID'
      | 'SESSION_REVOKED'
      | 'IDENTITY_PROVIDER_UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export interface SessionAuthenticator {
  authenticate(authorizationHeader: string | undefined): Promise<AuthenticatedIdentity>;
  assertActive(identity: AuthenticatedIdentity): Promise<void>;
  revoke(identity: AuthenticatedIdentity): Promise<void>;
}

export const SESSION_AUTHENTICATOR = Symbol('SESSION_AUTHENTICATOR');

type TokenVerifier = (token: string) => Promise<JWTPayload>;

interface WorkOsSessionClient {
  listSessions(
    userId: string,
    options: { limit: number },
  ): Promise<{ data: Array<{ id: string; status: string }> }>;
  revokeSession(options: { sessionId: string }): Promise<void>;
  getJwksUrl(clientId: string): string;
}

function issuerCandidates(issuer: string): string[] {
  const normalized = issuer.replace(/\/+$/u, '');
  return [normalized, `${normalized}/`];
}

function verifiesClient(payload: JWTPayload, clientId: string): boolean {
  if (payload.client_id === clientId) return true;
  if (typeof payload.aud === 'string') return payload.aud === clientId;
  return Array.isArray(payload.aud) && payload.aud.includes(clientId);
}

export class WorkOsSessionAuthenticator implements SessionAuthenticator {
  private readonly sessions: WorkOsSessionClient;
  private readonly verifyToken: TokenVerifier;

  constructor(
    private readonly environment: WorkOsEnvironment,
    options: { sessions?: WorkOsSessionClient; verifyToken?: TokenVerifier } = {},
  ) {
    const workos = new WorkOS(environment.WORKOS_API_KEY, {
      clientId: environment.WORKOS_CLIENT_ID,
    });
    this.sessions = options.sessions ?? workos.userManagement;
    if (options.verifyToken) {
      this.verifyToken = options.verifyToken;
    } else {
      const jwks = createRemoteJWKSet(
        new URL(this.sessions.getJwksUrl(environment.WORKOS_CLIENT_ID)),
      );
      this.verifyToken = async (token) =>
        (
          await jwtVerify(token, jwks, {
            issuer: issuerCandidates(environment.WORKOS_AUTHKIT_ISSUER),
            algorithms: ['RS256'],
          })
        ).payload;
    }
  }

  async authenticate(authorizationHeader: string | undefined): Promise<AuthenticatedIdentity> {
    const match = /^Bearer ([^\s]+)$/u.exec(authorizationHeader ?? '');
    if (!match?.[1]) {
      throw new AuthenticationError(
        'AUTHENTICATION_REQUIRED',
        'A WorkOS AuthKit bearer token is required.',
      );
    }

    let payload: JWTPayload;
    try {
      payload = await this.verifyToken(match[1]);
    } catch {
      throw new AuthenticationError('SESSION_INVALID', 'The WorkOS AuthKit session is invalid.');
    }
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.sub_profile === 'ai_agent' ||
      payload.act !== undefined ||
      !verifiesClient(payload, this.environment.WORKOS_CLIENT_ID)
    ) {
      throw new AuthenticationError('SESSION_INVALID', 'The WorkOS AuthKit session is invalid.');
    }
    const displayName = typeof payload.name === 'string' ? payload.name : payload.sub;
    return {
      provider: 'workos',
      subject: payload.sub,
      displayName,
      sessionId: payload.sid,
      authenticatedAt:
        typeof payload.auth_time === 'number' ? new Date(payload.auth_time * 1_000) : null,
    };
  }

  async assertActive(identity: AuthenticatedIdentity): Promise<void> {
    try {
      const sessions = await this.sessions.listSessions(identity.subject, { limit: 100 });
      if (
        !sessions.data.some(({ id, status }) => id === identity.sessionId && status === 'active')
      ) {
        throw new AuthenticationError('SESSION_REVOKED', 'The WorkOS AuthKit session is revoked.');
      }
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw new AuthenticationError(
        'IDENTITY_PROVIDER_UNAVAILABLE',
        'WorkOS AuthKit session state is unavailable.',
      );
    }
  }

  async revoke(identity: AuthenticatedIdentity): Promise<void> {
    try {
      await this.sessions.revokeSession({ sessionId: identity.sessionId });
    } catch {
      throw new AuthenticationError(
        'IDENTITY_PROVIDER_UNAVAILABLE',
        'WorkOS AuthKit could not revoke the session.',
      );
    }
  }
}

export function createWorkOsSessionAuthenticator(): SessionAuthenticator {
  return new WorkOsSessionAuthenticator(parseWorkOsEnvironment(process.env));
}

interface AuthenticatedRequest extends FastifyRequest {
  staffIdentity?: AuthenticatedIdentity;
}

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    @Inject(SESSION_AUTHENTICATOR) private readonly authenticator: SessionAuthenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.url.startsWith('/v1/health/')) return true;
    const currentRequestId = requestId(
      typeof request.headers['x-request-id'] === 'string'
        ? request.headers['x-request-id']
        : undefined,
    );
    try {
      request.staffIdentity = await this.authenticator.authenticate(request.headers.authorization);
      return true;
    } catch (error) {
      if (!(error instanceof AuthenticationError)) throw error;
      const status = error.code === 'IDENTITY_PROVIDER_UNAVAILABLE' ? 503 : 401;
      throw problem(
        status,
        error.code,
        status === 401 ? 'Authentication required' : 'Identity provider unavailable',
        error.message,
        currentRequestId,
      );
    }
  }
}

export const CurrentIdentity = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedIdentity => {
    const identity = context.switchToHttp().getRequest<AuthenticatedRequest>().staffIdentity;
    if (!identity)
      throw new Error('Authenticated identity is missing after the authentication guard.');
    return identity;
  },
);
