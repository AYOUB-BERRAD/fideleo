import { parseWorkOsEnvironment, type WorkOsEnvironment } from '@fideleo/config';
import {
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { WorkOS } from '@workos-inc/node';
import type { FastifyRequest } from 'fastify';
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from 'jose';
import { problem, requestId } from './problem';

export interface AuthenticatedIdentity {
  provider: string;
  subject: string;
  displayName: string;
  sessionId: string;
  sessionAudience: Exclude<SessionAudience, 'either'>;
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
  authenticate(
    authorizationHeader: string | undefined,
    audience?: SessionAudience,
  ): Promise<AuthenticatedIdentity>;
  assertActive(identity: AuthenticatedIdentity): Promise<void>;
  revoke(identity: AuthenticatedIdentity): Promise<void>;
}

export const SESSION_AUTHENTICATOR = Symbol('SESSION_AUTHENTICATOR');

export type SessionAudience = 'staff' | 'customer' | 'either';

type TokenVerifier = (token: string, clientId: string) => Promise<JWTPayload>;

interface WorkOsSessionClient {
  listSessions(
    userId: string,
    options: { limit: number },
  ): Promise<{ data: Array<{ id: string; status: string }> }>;
  revokeSession(options: { sessionId: string }): Promise<void>;
  getJwksUrl(clientId: string): string;
}

/**
 * Émetteurs acceptés pour un jeton AuthKit. WorkOS signe par défaut au nom de
 * `<base>/user_management/<clientId>` : avec une base nue (`https://api.workos.com`), cette forme
 * propre à chaque application est acceptée aussi, pour l'application commerçants comme clients.
 */
export function issuerCandidates(issuer: string, clientId: string): string[] {
  const normalized = issuer.replace(/\/+$/u, '');
  const candidates = [normalized, `${normalized}/`];
  if (!normalized.includes('/user_management/')) {
    candidates.push(`${normalized}/user_management/${clientId}`);
  }
  return candidates;
}

function verifiesClient(payload: JWTPayload, clientId: string): boolean {
  if (payload.client_id === clientId) return true;
  if (typeof payload.aud === 'string') return payload.aud === clientId;
  return Array.isArray(payload.aud) && payload.aud.includes(clientId);
}

/**
 * Les clés publiques de WorkOS n'ont pas pu être lues (réseau, délai, réponse illisible) : le jeton
 * n'est ni bon ni mauvais. Le dire invalide ferait refuser les passages hors ligne (FID-103).
 */
function isKeySourceFailure(error: unknown): boolean {
  if (!(error instanceof errors.JOSEError)) return true;
  return ['ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID', 'ERR_JOSE_GENERIC'].includes(error.code);
}

export class WorkOsSessionAuthenticator implements SessionAuthenticator {
  private readonly sessions: Record<Exclude<SessionAudience, 'either'>, WorkOsSessionClient>;
  private readonly verifyToken: TokenVerifier;

  constructor(
    private readonly environment: WorkOsEnvironment,
    options: {
      sessions?: WorkOsSessionClient;
      customerSessions?: WorkOsSessionClient;
      verifyToken?: TokenVerifier;
    } = {},
  ) {
    const staffWorkOs = new WorkOS(environment.WORKOS_API_KEY, {
      clientId: environment.WORKOS_CLIENT_ID,
    });
    const customerWorkOs = new WorkOS(environment.WORKOS_CUSTOMER_API_KEY, {
      clientId: environment.WORKOS_CUSTOMER_CLIENT_ID,
    });
    this.sessions = {
      staff: options.sessions ?? staffWorkOs.userManagement,
      customer: options.customerSessions ?? customerWorkOs.userManagement,
    };
    if (options.verifyToken) {
      this.verifyToken = options.verifyToken;
    } else {
      const jwksByClient = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
      this.verifyToken = async (token, clientId) => {
        let jwks = jwksByClient.get(clientId);
        if (!jwks) {
          const sessionAudience =
            clientId === environment.WORKOS_CUSTOMER_CLIENT_ID ? 'customer' : 'staff';
          jwks = createRemoteJWKSet(new URL(this.sessions[sessionAudience].getJwksUrl(clientId)));
          jwksByClient.set(clientId, jwks);
        }
        return (
          await jwtVerify(token, jwks, {
            issuer: issuerCandidates(environment.WORKOS_AUTHKIT_ISSUER, clientId),
            algorithms: ['RS256'],
          })
        ).payload;
      };
    }
  }

  async authenticate(
    authorizationHeader: string | undefined,
    audience: SessionAudience = 'staff',
  ): Promise<AuthenticatedIdentity> {
    const match = /^Bearer ([^\s]+)$/u.exec(authorizationHeader ?? '');
    if (!match?.[1]) {
      throw new AuthenticationError(
        'AUTHENTICATION_REQUIRED',
        'A WorkOS AuthKit bearer token is required.',
      );
    }

    const allowedClients: Array<{
      audience: Exclude<SessionAudience, 'either'>;
      clientId: string;
    }> =
      audience === 'staff'
        ? [{ audience: 'staff', clientId: this.environment.WORKOS_CLIENT_ID }]
        : audience === 'customer'
          ? [{ audience: 'customer', clientId: this.environment.WORKOS_CUSTOMER_CLIENT_ID }]
          : [
              { audience: 'staff', clientId: this.environment.WORKOS_CLIENT_ID },
              { audience: 'customer', clientId: this.environment.WORKOS_CUSTOMER_CLIENT_ID },
            ];
    let payload: JWTPayload | undefined;
    let matchedAudience: Exclude<SessionAudience, 'either'> | undefined;
    let keySourceFailed = false;
    for (const allowed of allowedClients) {
      try {
        const candidate = await this.verifyToken(match[1], allowed.clientId);
        if (verifiesClient(candidate, allowed.clientId)) {
          payload = candidate;
          matchedAudience = allowed.audience;
          break;
        }
      } catch (error) {
        // A distinct WorkOS application can expose a distinct JWKS URL; try the next allowed ID.
        keySourceFailed ||= isKeySourceFailure(error);
      }
    }
    if (!payload || !matchedAudience) {
      if (keySourceFailed) {
        throw new AuthenticationError(
          'IDENTITY_PROVIDER_UNAVAILABLE',
          'WorkOS AuthKit signing keys are unavailable.',
        );
      }
      throw new AuthenticationError('SESSION_INVALID', 'The WorkOS AuthKit session is invalid.');
    }
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp * 1_000 <= Date.now() ||
      payload.sub_profile === 'ai_agent' ||
      payload.act !== undefined ||
      !allowedClients.some(({ clientId }) => verifiesClient(payload!, clientId))
    ) {
      throw new AuthenticationError('SESSION_INVALID', 'The WorkOS AuthKit session is invalid.');
    }
    const displayName = typeof payload.name === 'string' ? payload.name : payload.sub;
    return {
      provider: 'workos',
      subject: payload.sub,
      displayName,
      sessionId: payload.sid,
      sessionAudience: matchedAudience,
      authenticatedAt:
        typeof payload.auth_time === 'number' ? new Date(payload.auth_time * 1_000) : null,
    };
  }

  async assertActive(identity: AuthenticatedIdentity): Promise<void> {
    try {
      const sessions = await this.sessions[identity.sessionAudience].listSessions(
        identity.subject,
        {
          limit: 100,
        },
      );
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
      await this.sessions[identity.sessionAudience].revokeSession({
        sessionId: identity.sessionId,
      });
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
  externalIdentity?: AuthenticatedIdentity;
}

const publicRouteMetadata = 'fideleo:public-route';
const sessionAudienceMetadata = 'fideleo:session-audience';

export const PublicRoute = () => SetMetadata(publicRouteMetadata, true);
export const RequireSessionAudience = (audience: SessionAudience) =>
  SetMetadata(sessionAudienceMetadata, audience);

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    @Inject(SESSION_AUTHENTICATOR) private readonly authenticator: SessionAuthenticator,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (
      this.reflector.getAllAndOverride<boolean>(publicRouteMetadata, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    ) {
      return true;
    }
    const audience =
      this.reflector.getAllAndOverride<SessionAudience>(sessionAudienceMetadata, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'staff';
    const currentRequestId = requestId(
      typeof request.headers['x-request-id'] === 'string'
        ? request.headers['x-request-id']
        : undefined,
    );
    try {
      request.externalIdentity = await this.authenticator.authenticate(
        request.headers.authorization,
        audience,
      );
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
    const identity = context.switchToHttp().getRequest<AuthenticatedRequest>().externalIdentity;
    if (!identity)
      throw new Error('Authenticated identity is missing after the authentication guard.');
    return identity;
  },
);
