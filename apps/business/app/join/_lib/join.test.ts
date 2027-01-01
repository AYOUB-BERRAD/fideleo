import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJoinStore, isStoreId, joinAndIssueCard } from './api';
import { readJoinConfig } from './config';
import { metadata } from '../layout';
import { joinTexts, pickJoinLanguage, walletConsentVersion, withJoinLanguage } from './i18n';
import { monogram } from './monogram';
import { isJoinProvider, joinCallbackUrl, newPkce, readJoinPreferences, sameState } from './oauth';
import { joinSealed, seal, splitSealed, unseal } from './seal';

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

describe('oversized card cookie (FID-98)', () => {
  const now = new Date('2026-12-24T12:00:00Z');
  const jar = (chunks: Array<{ name: string; value: string }>) => (name: string) =>
    chunks.find((chunk) => chunk.name === name)?.value;

  it('splits a signed Google link under the 4,096-byte browser limit and reads it back', () => {
    const card = { googleWalletSaveUrl: 'https://pay.google.com/gp/v/save/' + 'a'.repeat(5_000) };
    const chunks = splitSealed('card', seal(card, secret, now, 60_000))!;
    expect(chunks.length).toBeGreaterThan(1);
    for (const { name, value } of chunks) expect(name.length + value.length).toBeLessThan(3_800);
    expect(unseal(joinSealed('card', jar(chunks)), secret, now)).toEqual(card);
    expect(unseal(joinSealed('card', jar(chunks.slice(0, 1))), secret, now)).toBeNull();
  });
  it('clears the chunks of a longer previous card and refuses an absurd size', () => {
    const chunks = splitSealed('card', seal({ a: 1 }, secret, now, 60_000))!;
    expect(chunks.slice(1).every(({ value }) => value === '')).toBe(true);
    expect(unseal(joinSealed('card', jar(chunks)), secret, now)).toEqual({ a: 1 });
    expect(splitSealed('card', 'x'.repeat(20_000))).toBeNull();
    expect(joinSealed('card', () => undefined)).toBeUndefined();
  });
});

describe('join page referrer (FID-98)', () => {
  it('lets the browser send the real Origin with the form', () => {
    // « no-referrer » : le navigateur envoie `Origin: null` et /sign-in répond 403.
    expect(metadata.referrer).toBe('same-origin');
  });
});

describe('join config', () => {
  const base = {
    WORKOS_CUSTOMER_CLIENT_ID: 'client_test',
    JOIN_PUBLIC_ORIGIN: 'https://app.fideleoo.ma',
    JOIN_COOKIE_SECRET: secret,
  };
  it('reads a complete configuration', () => {
    expect(readJoinConfig(base)).toMatchObject({
      customerClientId: 'client_test',
      publicOrigin: 'https://app.fideleoo.ma',
    });
  });
  it('is disabled when a value is missing or unsafe', () => {
    expect(readJoinConfig({ ...base, JOIN_COOKIE_SECRET: 'short' })).toBeNull();
    expect(readJoinConfig({ ...base, JOIN_PUBLIC_ORIGIN: 'https://app.fideleoo.ma/x' })).toBeNull();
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
          JOIN_PUBLIC_ORIGIN: 'https://app.fideleoo.ma',
          JOIN_COOKIE_SECRET: secret,
        })!,
      ),
    ).toBe('https://app.fideleoo.ma/join/callback');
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
  it('reports a stopped or slow API as unavailable (FID-96)', async () => {
    const slow = vi.fn(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    await expect(fetchJoinStore('http://api/v1', storeId, slow)).rejects.toThrow(
      /^Directory unavailable/u,
    );
  });
  it('joins then issues the card, and reports a closed program', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.endsWith('/memberships'))
          return Response.json({ membershipId, status: 'ACTIVE' }, { status: 201 });
        return Response.json(
          {
            code: 'FDC1-' + 'A'.repeat(26),
            googleWalletSaveUrl: 'https://pay.google.com/gp/v/save/token',
            appleWalletSaveUrl: 'https://passinstance.com/d/abc123',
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
    expect(result).toMatchObject({
      status: 'READY',
      googleWalletSaveUrl: 'https://pay.google.com/gp/v/save/token',
      appleWalletSaveUrl: 'https://passinstance.com/d/abc123',
    });
    // Un lien Apple hors de Passinstance n'est jamais affiché (FID-91).
    for (const appleWalletSaveUrl of [
      'https://evil.example/pass',
      'https://passinstance.com.evil.example/d/x',
      'http://passinstance.com/d/x',
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) =>
          url.endsWith('/memberships')
            ? Response.json({ membershipId, status: 'ACTIVE' }, { status: 201 })
            : Response.json(
                { code: 'FDC1-' + 'A'.repeat(26), googleWalletSaveUrl: null, appleWalletSaveUrl },
                { status: 201 },
              ),
        ),
      );
      await expect(joinAndIssueCard('http://api/v1', tenantId, 'access')).resolves.toMatchObject({
        appleWalletSaveUrl: null,
      });
    }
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
          return Response.json({ membershipId, status: 'ACTIVE' }, { status: 201 });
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
        `http://api/v1/me/memberships/${membershipId}/wallet-consent`,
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
    expect(readJoinPreferences(form({ wallet: 'oui', langue: 'ar' })).language).toBe('ar');
    expect(readJoinPreferences(form({ wallet: 'oui', langue: 'ary' })).language).toBe('ary');
    expect(readJoinPreferences(form({ wallet: 'oui', langue: 'xx' }))).not.toHaveProperty(
      'language',
    );
  });
  it('withdraws an earlier consent, and says so when it could not (FID-99)', async () => {
    const data = new FormData();
    data.set('wallet', 'oui');
    data.set('retrait', 'oui');
    const preferences = readJoinPreferences(data);
    expect(preferences).toEqual({ walletConsent: false, withdrawConsent: true, birthday: null });
    const bodies: string[] = [];
    let status = 200;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/wallet-consent')) {
          bodies.push(init?.body as string);
          return Response.json({}, { status });
        }
        if (url.endsWith('/memberships'))
          return Response.json({ membershipId, status: 'ACTIVE' }, { status: 201 });
        return Response.json({ code: 'FDC1-' + 'A'.repeat(26) }, { status: 201 });
      }),
    );
    const join = () => joinAndIssueCard('http://api/v1', tenantId, 'access', fetch, preferences);
    expect((await join()).status).toBe('READY');
    expect(bodies).toEqual([
      JSON.stringify({ decision: 'DENIED', policyVersion: 'wallet-marketing-v1' }),
    ]);
    status = 503;
    await expect(join()).rejects.toThrow('Wallet consent failed');
  });
  it.each(['ar', 'ary'] as const)(
    'records the %s consent text as its own version',
    async (language) => {
      const bodies: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url.endsWith('/wallet-consent')) bodies.push(init?.body as string);
          if (url.endsWith('/memberships'))
            return Response.json({ membershipId, status: 'ACTIVE' }, { status: 201 });
          if (url.endsWith('/wallet-card'))
            return Response.json({ code: 'FDC1-' + 'A'.repeat(26) }, { status: 201 });
          return Response.json({}, { status: 200 });
        }),
      );
      await joinAndIssueCard('http://api/v1', tenantId, 'access', fetch, {
        walletConsent: true,
        birthday: null,
        language,
      });
      expect(bodies).toEqual([
        JSON.stringify({ decision: 'GRANTED', policyVersion: `wallet-marketing-v1-${language}` }),
      ]);
    },
  );
});

describe('client pages language (FID-90)', () => {
  it('follows the explicit choice, then the browser, then French', () => {
    expect(pickJoinLanguage('ar', 'fr-FR')).toBe('ar');
    expect(pickJoinLanguage('fr', 'ar-MA,ar;q=0.9')).toBe('fr');
    expect(pickJoinLanguage(undefined, 'ar-EG,fr;q=0.8')).toBe('ar');
    // Arabe du Maroc = darija (FID-106).
    expect(pickJoinLanguage(undefined, 'ar-MA,fr;q=0.8')).toBe('ary');
    expect(pickJoinLanguage(undefined, 'ary')).toBe('ary');
    expect(pickJoinLanguage('ar', 'ar-MA')).toBe('ar');
    expect(pickJoinLanguage(undefined, 'fr-MA,ar;q=0.8')).toBe('fr');
    expect(pickJoinLanguage(['ar', 'fr'], null)).toBe('fr');
    expect(pickJoinLanguage('en', 'arn')).toBe('fr');
  });
  it('keeps the language across redirects, French staying implicit', () => {
    expect(withJoinLanguage('/join/x', 'ar')).toBe('/join/x?langue=ar');
    expect(withJoinLanguage('/join/x?erreur=ferme', 'ar')).toBe('/join/x?erreur=ferme&langue=ar');
    expect(withJoinLanguage('/join/x', 'ary')).toBe('/join/x?langue=ary');
    expect(withJoinLanguage('/join/x', 'fr')).toBe('/join/x');
    expect(withJoinLanguage('/join/x', undefined)).toBe('/join/x');
  });
  it('shows the consent texts recorded by the API, word for word', () => {
    expect(walletConsentVersion('ar')).toBe('wallet-marketing-v1-ar');
    expect(walletConsentVersion(undefined)).toBe('wallet-marketing-v1');
    // Doit rester identique aux textes de packages/domain/src/consents/consent.ts.
    expect(joinTexts.fr.walletConsent).toBe(
      'J’accepte de recevoir sur ma carte Wallet les messages de ce commerçant, dont un message pour mon anniversaire.',
    );
    expect(joinTexts.ar.walletConsent).toBe(
      'أوافق على تلقي رسائل هذا التاجر على بطاقتي في Wallet، ومنها رسالة بمناسبة عيد ميلادي.',
    );
    expect(walletConsentVersion('ary')).toBe('wallet-marketing-v1-ary');
    expect(joinTexts.ary.walletConsent).toBe(
      'كنقبل توصلني على الكارط ديالي فـ Wallet الميساجات ديال هاد المحل، ومنها ميساج فعيد الميلاد ديالي.',
    );
  });
  it.each(['ar', 'ary'] as const)('translates every text in %s, right to left', (language) => {
    expect(Object.keys(joinTexts[language]).sort()).toEqual(Object.keys(joinTexts.fr).sort());
    expect(joinTexts[language].months).toHaveLength(12);
    expect(joinTexts[language].direction).toBe('rtl');
    expect(joinTexts[language].fine('Café Atlas')).toContain('Café Atlas');
  });
});
