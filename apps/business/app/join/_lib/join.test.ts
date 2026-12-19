import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJoinStore, isStoreId, joinAndIssueCard } from './api';
import { readJoinConfig } from './config';
import { monogram } from './monogram';
import { isJoinProvider, joinCallbackUrl, newPkce, readJoinPreferences, sameState } from './oauth';
import { seal, unseal } from './seal';

const secret = 'x'.repeat(40);
const storeId = '11111111-1111-4111-8111-111111111111';
const tenantId = '22222222-2222-4222-8222-222222222222';
const membershipId = '33333333-3333-4333-8333-333333333333';

afterEach(() => vi.unstubAllGlobals());

describe('join cookie seal', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  it('round-trips a value until it expires', () => {
    const sealed = seal({ a: 1 }, secret, now, 60_000);
    expect(unseal(sealed, secret, now)).toEqual({ a: 1 });
    expect(unseal(sealed, secret, new Date(now.getTime() + 60_001))).toBeNull();
  });
  it('rejects tampering, another secret and garbage', () => {
    const sealed = seal({ a: 1 }, secret, now, 60_000);
    const tampered = sealed.slice(0, -2) + (sealed.endsWith('AA') ? 'BB' : 'AA');
    expect(unseal(tampered, secret, now)).toBeNull();
    expect(unseal(sealed, 'y'.repeat(40), now)).toBeNull();
    expect(unseal('v1.a.b.c', secret, now)).toBeNull();
    expect(unseal(undefined, secret, now)).toBeNull();
  });
});

describe('join config', () => {
  const base = {
    WORKOS_CUSTOMER_CLIENT_ID: 'client_test',
    JOIN_PUBLIC_ORIGIN: 'https://app.fideleo.ma',
    JOIN_COOKIE_SECRET: secret,
  };
  it('reads a complete configuration', () => {
    expect(readJoinConfig(base)).toMatchObject({
      customerClientId: 'client_test',
      publicOrigin: 'https://app.fideleo.ma',
    });
  });
  it('is disabled when a value is missing or unsafe', () => {
    expect(readJoinConfig({ ...base, JOIN_COOKIE_SECRET: 'short' })).toBeNull();
    expect(readJoinConfig({ ...base, JOIN_PUBLIC_ORIGIN: 'https://app.fideleo.ma/x' })).toBeNull();
    expect(readJoinConfig({ ...base, WORKOS_CUSTOMER_CLIENT_ID: '' })).toBeNull();
  });
});

describe('join OAuth helpers', () => {
  it('accepts only the three chosen providers', () => {
    expect(['google', 'apple', 'email'].every(isJoinProvider)).toBe(true);
    expect(isJoinProvider('phone')).toBe(false);
  });
  it('creates an S256 PKCE pair and compares states safely', () => {
    const pkce = newPkce();
    expect(pkce.codeVerifier).toMatch(/^[\w-]{43,}$/);
    expect(pkce.codeChallenge).not.toBe(pkce.codeVerifier);
    expect(sameState('abc', 'abc')).toBe(true);
    expect(sameState('abc', 'abd')).toBe(false);
    expect(sameState('abc', null)).toBe(false);
  });
  it('builds the callback on the configured origin', () => {
    expect(
      joinCallbackUrl(
        readJoinConfig({
          WORKOS_CUSTOMER_CLIENT_ID: 'client_test',
          JOIN_PUBLIC_ORIGIN: 'https://app.fideleo.ma',
          JOIN_COOKIE_SECRET: secret,
        })!,
      ),
    ).toBe('https://app.fideleo.ma/join/callback');
  });
  it('draws a monogram from the merchant name', () => {
    expect(monogram('Café Atlas')).toBe('CA');
    expect(monogram('  ')).toBe('F');
  });
});

describe('join API calls', () => {
  it('validates store ids and reads the published store', async () => {
    expect(isStoreId('nope')).toBe(false);
    const fetchMock = vi.fn(async () =>
      Response.json({
        id: storeId,
        tenantId,
        tenantName: 'Café Atlas',
        name: 'Maarif',
        city: 'Casablanca',
        benefits: '10 cafés = 1 offert',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchJoinStore('http://api/v1', storeId)).resolves.toMatchObject({
      tenantId,
      tenantName: 'Café Atlas',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    await expect(fetchJoinStore('http://api/v1', storeId)).resolves.toBeNull();
  });
  it('joins then issues the card, and reports a closed program', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.endsWith('/memberships'))
          return Response.json({ id: membershipId, status: 'ACTIVE' }, { status: 201 });
        return Response.json(
          {
            code: 'FDC1-' + 'A'.repeat(26),
            googleWalletSaveUrl: 'https://pay.google.com/gp/v/save/token',
          },
          { status: 201 },
        );
      }),
    );
    const result = await joinAndIssueCard('http://api/v1', tenantId, 'access');
    expect(calls).toEqual([
      `http://api/v1/tenants/${tenantId}/memberships`,
      `http://api/v1/me/memberships/${membershipId}/wallet-card`,
    ]);
    expect(result.status).toBe('READY');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 409 })),
    );
    await expect(joinAndIssueCard('http://api/v1', tenantId, 'access')).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
  });
  it('saves the WALLET consent then the birthday, without blocking the card (FID-88)', async () => {
    const calls: Array<[string, string | undefined]> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push([url, init?.body as string | undefined]);
        if (url.endsWith('/memberships'))
          return Response.json({ id: membershipId, status: 'ACTIVE' }, { status: 201 });
        if (url.endsWith('/wallet-card'))
          return Response.json({ code: 'FDC1-' + 'A'.repeat(26) }, { status: 201 });
        if (url.endsWith('/birthday')) throw new Error('network');
        return Response.json({}, { status: 200 });
      }),
    );
    const result = await joinAndIssueCard('http://api/v1', tenantId, 'access', fetch, {
      walletConsent: true,
      birthday: { month: 3, day: 14 },
    });
    expect(result.status).toBe('READY');
    expect(calls.slice(2)).toEqual([
      [
        `http://api/v1/me/memberships/${membershipId}/consents/WALLET`,
        JSON.stringify({ decision: 'GRANTED', policyVersion: 'wallet-marketing-v1' }),
      ],
      [`http://api/v1/me/memberships/${membershipId}/birthday`, '{"month":3,"day":14}'],
    ]);
  });
  it('reads the join form: no consent by default, birthday only with consent', () => {
    const form = (entries: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(entries)) data.set(key, value);
      return data;
    };
    expect(readJoinPreferences(form({ mois: '3', jour: '14' }))).toEqual({
      walletConsent: false,
      birthday: null,
    });
    expect(readJoinPreferences(form({ wallet: 'oui', mois: '3', jour: '14' }))).toEqual({
      walletConsent: true,
      birthday: { month: 3, day: 14 },
    });
    expect(readJoinPreferences(form({ wallet: 'oui', mois: '2', jour: '30' }))).toEqual({
      walletConsent: true,
      birthday: null,
    });
    expect(readJoinPreferences(form({ wallet: 'oui', mois: '', jour: '' })).birthday).toBeNull();
  });
});
