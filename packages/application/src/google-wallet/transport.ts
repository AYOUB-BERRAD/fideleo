import { createSign } from 'node:crypto';
import {
  GoogleWalletCardProvider,
  type GoogleWalletConfig,
  type GoogleWalletResponse,
  type GoogleWalletTransport,
} from './card-provider';

/**
 * Accès authentifié à l'API Google Wallet (FID-78, ADR-014) avec le compte de service.
 *
 * Le jeton d'accès est obtenu par l'échange « JWT bearer » d'OAuth 2.0 (RFC 7523) : une assertion
 * signée localement avec la clé privée, échangée contre un jeton d'une heure, gardé en mémoire.
 * La fonction `fetch` est injectée : aucun appel réseau dans les tests.
 */

export const googleOAuthTokenUrl = 'https://oauth2.googleapis.com/token';
export const googleWalletApiOrigin = 'https://walletobjects.googleapis.com';
export const googleWalletIssuerScope = 'https://www.googleapis.com/auth/wallet_object.issuer';

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface GoogleServiceAccountCredentials {
  serviceAccountEmail: string;
  privateKeyPem: string;
}

const base64Url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

export class GoogleWalletAuthError extends Error {
  constructor(readonly status: number) {
    super(`Google OAuth token request failed with HTTP ${status}.`);
    this.name = 'GoogleWalletAuthError';
  }
}

/** Jeton d'accès du compte de service, renouvelé une minute avant son expiration. */
export class GoogleServiceAccountTokenSource {
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly credentials: GoogleServiceAccountCredentials,
    private readonly fetch: FetchLike,
    private readonly now: () => Date = () => new Date(),
  ) {}

  assertion(): string {
    const issuedAt = Math.floor(this.now().getTime() / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: this.credentials.serviceAccountEmail,
      scope: googleWalletIssuerScope,
      aud: googleOAuthTokenUrl,
      iat: issuedAt,
      exp: issuedAt + 3600,
    };
    const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
    const signature = createSign('RSA-SHA256')
      .update(signingInput)
      .sign(this.credentials.privateKeyPem);
    return `${signingInput}.${base64Url(signature)}`;
  }

  async token(): Promise<string> {
    const nowMs = this.now().getTime();
    if (this.cached && this.cached.expiresAt - 60_000 > nowMs) return this.cached.token;
    const response = await this.fetch(googleOAuthTokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: this.assertion(),
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) throw new GoogleWalletAuthError(response.status);
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string' || body.access_token.length === 0)
      throw new GoogleWalletAuthError(response.status);
    const lifetime =
      typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
    const accessToken = body.access_token;
    this.cached = { token: accessToken, expiresAt: nowMs + lifetime * 1000 };
    return accessToken;
  }

  /** Oublie le jeton (réponse 401 : jeton révoqué ou expiré plus tôt que prévu). */
  invalidate(): void {
    this.cached = null;
  }
}

/** Transport HTTP vers walletobjects.googleapis.com. Un 401 renouvelle le jeton une fois. */
export class FetchGoogleWalletTransport implements GoogleWalletTransport {
  constructor(
    private readonly tokens: GoogleServiceAccountTokenSource,
    private readonly fetch: FetchLike,
  ) {}

  async request(
    method: 'POST' | 'PATCH',
    path: string,
    body: Record<string, unknown>,
  ): Promise<GoogleWalletResponse> {
    if (!path.startsWith('/walletobjects/v1/')) throw new Error('Unsupported Google Wallet path.');
    let response = await this.send(method, path, body);
    if (response.status === 401) {
      this.tokens.invalidate();
      response = await this.send(method, path, body);
    }
    return { status: response.status };
  }

  private async send(method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>) {
    let token: string;
    try {
      token = await this.tokens.token();
    } catch (error) {
      // Un refus d'authentification est traité comme une réponse du fournisseur (non ambiguë).
      if (error instanceof GoogleWalletAuthError)
        return { status: error.status === 429 || error.status >= 500 ? 503 : 401 };
      throw error;
    }
    return this.fetch(`${googleWalletApiOrigin}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  }
}

/** Adaptateur complet : signature des liens et mises à jour authentifiées. */
export function createGoogleWalletCardProvider(
  config: GoogleWalletConfig,
  fetchImplementation: FetchLike,
): GoogleWalletCardProvider {
  const tokens = new GoogleServiceAccountTokenSource(config, fetchImplementation);
  return new GoogleWalletCardProvider(
    config,
    new FetchGoogleWalletTransport(tokens, fetchImplementation),
  );
}
