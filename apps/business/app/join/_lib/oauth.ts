import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { WorkOS } from '@workos-inc/node';
import type { JoinConfig } from './config';

/**
 * Connexion du client web (FID-79, ADR-011) : application WorkOS Customer en client public PKCE.
 * Le code verifier et le state restent côté serveur, dans un cookie chiffré de 10 minutes.
 */
export const joinProviders = {
  google: 'GoogleOAuth',
  apple: 'AppleOAuth',
  email: 'authkit',
} as const;
export type JoinProvider = keyof typeof joinProviders;

export function isJoinProvider(value: string | null): value is JoinProvider {
  return value !== null && Object.hasOwn(joinProviders, value);
}

export interface PendingJoin {
  state: string;
  codeVerifier: string;
  storeId: string;
  tenantId: string;
  tenantName: string;
}

/** Carte émise, gardée 10 minutes pour afficher la page « Ta carte est prête ». */
export interface JoinedCard {
  storeId: string;
  tenantName: string;
  code: string;
  googleWalletSaveUrl: string | null;
}

export const pendingJoinCookie = 'fideleo_join_pending';
export const joinedCardCookie = 'fideleo_join_card';
export const joinCookieTtlMs = 10 * 60 * 1000;

export function newPkce(): { state: string; codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url');
  return {
    state: randomBytes(24).toString('base64url'),
    codeVerifier,
    codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
  };
}

export function sameState(expected: string, received: string | null): boolean {
  if (received === null) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function joinCallbackUrl(config: JoinConfig): string {
  return `${config.publicOrigin}/join/callback`;
}

function workos(config: JoinConfig): WorkOS {
  return new WorkOS({ clientId: config.customerClientId });
}

export function authorizationUrl(
  config: JoinConfig,
  provider: JoinProvider,
  pkce: { state: string; codeChallenge: string },
): string {
  return workos(config).userManagement.getAuthorizationUrl({
    clientId: config.customerClientId,
    provider: joinProviders[provider],
    redirectUri: joinCallbackUrl(config),
    state: pkce.state,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: 'S256',
  });
}

export async function exchangeCode(
  config: JoinConfig,
  code: string,
  codeVerifier: string,
): Promise<string> {
  const result = await workos(config).userManagement.authenticateWithCodeAndVerifier({
    clientId: config.customerClientId,
    code,
    codeVerifier,
  });
  return result.accessToken;
}
