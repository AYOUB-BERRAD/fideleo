import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FetchGoogleWalletTransport,
  GoogleServiceAccountTokenSource,
  googleOAuthTokenUrl,
  googleWalletIssuerScope,
  type FetchLike,
} from './transport';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const credentials = {
  serviceAccountEmail: 'wallet@fideleo-test.iam.gserviceaccount.com',
  privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function scriptedFetch(responses: { status: number; body?: unknown }[]) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const next = responses.shift();
    if (!next) throw new Error('unexpected call');
    return { status: next.status, json: async () => next.body ?? {} };
  };
  return { fetch, calls };
}

const tokenResponse = (token: string) => ({
  status: 200,
  body: { access_token: token, expires_in: 3600, token_type: 'Bearer' },
});

describe('Google service account OAuth (FID-78)', () => {
  it('signs a JWT bearer assertion for the Wallet issuer scope and caches the token', async () => {
    let clock = Date.parse('2026-12-14T10:00:00.000Z');
    const { fetch, calls } = scriptedFetch([tokenResponse('t1'), tokenResponse('t2')]);
    const tokens = new GoogleServiceAccountTokenSource(credentials, fetch, () => new Date(clock));

    await expect(tokens.token()).resolves.toBe('t1');
    clock += 30 * 60_000;
    await expect(tokens.token()).resolves.toBe('t1');
    expect(calls).toHaveLength(1);

    const request = calls[0];
    if (!request) throw new Error('expected token request');
    expect(request.url).toBe(googleOAuthTokenUrl);
    const form = new URLSearchParams(request.body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [header, claims, signature] = (form.get('assertion') ?? '').split('.');
    if (!header || !claims || !signature) throw new Error('malformed assertion');
    expect(
      createVerify('RSA-SHA256')
        .update(`${header}.${claims}`)
        .verify(publicKey, Buffer.from(signature, 'base64url')),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      iss: credentials.serviceAccountEmail,
      scope: googleWalletIssuerScope,
      aud: googleOAuthTokenUrl,
      iat: Date.parse('2026-12-14T10:00:00.000Z') / 1000,
      exp: Date.parse('2026-12-14T10:00:00.000Z') / 1000 + 3600,
    });

    // Renouvelé dans la dernière minute avant expiration.
    clock += 29 * 60_000 + 1;
    await expect(tokens.token()).resolves.toBe('t2');
  });

  it('never leaks the private key in errors', async () => {
    const { fetch } = scriptedFetch([{ status: 400, body: { error: 'invalid_grant' } }]);
    const tokens = new GoogleServiceAccountTokenSource(credentials, fetch);
    const error = await tokens.token().catch((caught: unknown) => caught);
    expect(String(error)).toContain('HTTP 400');
    expect(String(error)).not.toContain('PRIVATE KEY');
  });
});

describe('FetchGoogleWalletTransport (FID-78)', () => {
  it('sends JSON with a bearer token to walletobjects only', async () => {
    const { fetch, calls } = scriptedFetch([tokenResponse('t1'), { status: 200 }]);
    const transport = new FetchGoogleWalletTransport(
      new GoogleServiceAccountTokenSource(credentials, fetch),
      fetch,
    );
    await expect(
      transport.request('PATCH', '/walletobjects/v1/loyaltyObject/1.card-x', { state: 'ACTIVE' }),
    ).resolves.toEqual({ status: 200 });
    expect(calls[1]).toEqual({
      url: 'https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject/1.card-x',
      method: 'PATCH',
      headers: { authorization: 'Bearer t1', 'content-type': 'application/json' },
      body: '{"state":"ACTIVE"}',
    });
    await expect(transport.request('POST', '/other/v1/x', {})).rejects.toThrow(
      'Unsupported Google Wallet path.',
    );
  });

  it('renews the token once on 401', async () => {
    const { fetch, calls } = scriptedFetch([
      tokenResponse('old'),
      { status: 401 },
      tokenResponse('new'),
      { status: 200 },
    ]);
    const transport = new FetchGoogleWalletTransport(
      new GoogleServiceAccountTokenSource(credentials, fetch),
      fetch,
    );
    await expect(transport.request('POST', '/walletobjects/v1/loyaltyObject', {})).resolves.toEqual(
      { status: 200 },
    );
    expect(calls.map(({ headers }) => headers.authorization ?? 'token')).toEqual([
      'token',
      'Bearer old',
      'token',
      'Bearer new',
    ]);
  });

  it('turns an OAuth refusal into a provider status instead of an ambiguous failure', async () => {
    const unavailable = scriptedFetch([{ status: 503 }]);
    await expect(
      new FetchGoogleWalletTransport(
        new GoogleServiceAccountTokenSource(credentials, unavailable.fetch),
        unavailable.fetch,
      ).request('POST', '/walletobjects/v1/loyaltyObject', {}),
    ).resolves.toEqual({ status: 503 });

    const refused = scriptedFetch([{ status: 400 }, { status: 400 }]);
    await expect(
      new FetchGoogleWalletTransport(
        new GoogleServiceAccountTokenSource(credentials, refused.fetch),
        refused.fetch,
      ).request('POST', '/walletobjects/v1/loyaltyObject', {}),
    ).resolves.toEqual({ status: 401 });
  });
});
