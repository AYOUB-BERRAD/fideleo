import { NextRequest, type NextFetchEvent } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { protect } = vi.hoisted(() => ({ protect: vi.fn() }));
vi.mock('@workos-inc/authkit-nextjs', () => ({ authkitProxy: () => protect }));
import proxy from './proxy';
const event = {} as NextFetchEvent;
const id = '11111111-1111-4111-8111-111111111111';
const documents = [
  '/fideleoo',
  '/fideleoo/',
  '/confidentialite',
  '/connexion/interrompue',
  '/conditions',
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.svg',
  '/logo-carte.png',
];
const pages = [
  ...documents,
  '/discover',
  '/discover/',
  `/discover/stores/${id}`,
  `/discover/merchants/${id}/`,
  `/discover/api/stores/${id}`,
  `/join/${id}`,
  `/join/${id}/sign-in`,
  `/join/${id}/carte`,
  '/join/callback',
  `/images-carte/${id}/3/tampons-4-10.png`,
  '/caisse',
  '/caisse/activer',
];
const terminalCookie = `fideleo_terminal=fdt_${'C'.repeat(43)}`;

describe('Integrated public site, directory and protected Business boundary', () => {
  beforeEach(() => {
    protect.mockReset().mockReturnValue(new Response(null, { status: 401 }));
  });
  it.each(pages)('serves GET/HEAD without invoking WorkOS: %s', async (path) => {
    for (const method of ['GET', 'HEAD']) {
      const response = await proxy(
        new NextRequest(`https://example.test${path}`, { method }),
        event,
      );
      expect(response?.status).toBe(200);
    }
    expect(protect).not.toHaveBeenCalled();
  });
  it('keeps anonymous directory search as the only public POST', async () => {
    expect(
      (
        await proxy(
          new NextRequest('https://example.test/discover/api/search', { method: 'POST' }),
          event,
        )
      )?.status,
    ).toBe(200);
    expect(protect).not.toHaveBeenCalled();
  });
  it('slows down repeated activation attempts from one address only (FID-99)', async () => {
    const attempt = (address: string) =>
      proxy(
        new NextRequest('https://example.test/caisse/api/activation', {
          method: 'POST',
          headers: { 'x-forwarded-for': address },
        }),
        event,
      );
    for (let index = 0; index < 20; index++)
      expect((await attempt('203.0.113.7'))?.status).toBe(200);
    const refused = await attempt('203.0.113.7');
    expect(refused?.status).toBe(429);
    expect(refused?.headers.get('retry-after')).toBe('60');
    expect((await attempt('203.0.113.8'))?.status).toBe(200);
  });
  it.each(documents)('rejects mutations and Server Actions on public document %s', async (path) => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const response = await proxy(
        new NextRequest(`https://example.test${path}`, {
          method,
          headers: { 'Next-Action': 'untrusted-action-id' },
        }),
        event,
      );
      expect(response?.status).toBe(405);
      expect(response?.headers.get('Allow')).toBe('GET, HEAD');
    }
    expect(protect).not.toHaveBeenCalled();
  });
  it.each(pages)('does not exempt a Next Action on an anonymous read: %s', async (path) => {
    const request = new NextRequest(`https://example.test${path}`, {
      headers: { 'Next-Action': 'action' },
    });
    expect((await proxy(request, event))?.status).toBe(401);
    expect(protect).toHaveBeenCalledExactlyOnceWith(request, event);
  });
  it.each([
    ['GET', '/'],
    ['GET', '/operations'],
    ['GET', '/onboarding'],
    ['GET', '/settings'],
    ['GET', '/customers'],
    ['GET', '/segments'],
    ['GET', '/audit'],
    ['GET', '/campaigns'],
    ['GET', '/directory-settings'],
    ['GET', '/sign-in'],
    ['GET', '/callback'],
    ['GET', '/fideleoo/cafe/prive'],
    ['GET', '/fideleo-admin'],
    ['GET', '/fideleoo/Cafe2'],
    ['GET', '/robots.txt/private'],
    ['GET', '/sitemap.xml/private'],
    ['GET', '/favicon.svg/private'],
    ['POST', '/discover'],
    ['GET', '/discover/private'],
    ['GET', '/discover-evil'],
    ['GET', '/discover/api/search'],
    ['PUT', '/discover/api/search'],
    ['POST', `/discover/api/stores/${id}`],
    ['GET', `/discover/api/stores/${id}/private`],
    ['GET', '/discover/stores/not-a-uuid'],
    ['GET', `/discover/merchants/${id}/private`],
    ['POST', `/join/${id}`],
    ['POST', '/join/callback'],
    ['POST', `/join/${id}/sign-in/extra`],
    ['PUT', `/join/${id}/sign-in`],
    ['GET', '/join'],
    ['GET', '/join/not-a-uuid'],
    ['GET', `/join/${id}/private`],
    ['GET', `/join/${id}/carte/extra`],
    ['GET', '/caisses'],
    // FID-86 : le lien d'avis Google se règle avec la session du commerçant.
    ['GET', '/avis-google'],
    ['PUT', '/avis-google/api'],
    // FID-87 : résultats derrière la session du commerçant.
    ['GET', '/resultats'],
    ['GET', '/resultats/api'],
    // FID-88 : relances Wallet derrière la session du commerçant.
    ['GET', '/relances'],
    ['GET', '/relances/api'],
    ['PUT', '/relances/api'],
    // FID-89 : message du commerçant derrière la session du commerçant.
    ['GET', '/messages'],
    ['GET', '/messages/api'],
    ['POST', '/messages/api'],
    // FID-107 : liste de clients à inviter derrière la session du commerçant.
    ['GET', '/invitations'],
    ['GET', '/invitations/api'],
    ['POST', '/invitations/api'],
    ['PATCH', '/invitations/api'],
    ['DELETE', '/invitations/api'],
    // FID-92 : affiches QR derrière la session du commerçant.
    ['GET', '/affiches'],
    ['GET', '/affiches/11111111-1111-4111-8111-111111111111'],
    ['GET', '/caisse/activer/extra'],
    ['GET', '/caisse/api/activation'],
    ['POST', '/caisse/api/sortie'],
    // FID-101 : l'entrée unique et la console restent derrière AuthKit.
    ['GET', '/connexion'],
    ['GET', '/admin'],
    ['GET', '/admin/api/me'],
    // FID-81 : l'inscription passe par AuthKit (écran 1 et renvoi WorkOS autorisés sans session).
    ['GET', '/inscription'],
    ['GET', '/inscription/compte'],
    ['GET', '/inscription/commerce'],
    ['GET', '/inscription/carte'],
    ['GET', '/inscription/prete'],
    ['POST', '/inscription/api/commerce'],
    ['POST', '/inscription/api/carte'],
  ])('%s %s retains the private guard', async (method, path) => {
    const request = new NextRequest(`https://example.test${path}`, { method });
    expect((await proxy(request, event))?.status).toBe(401);
    expect(protect).toHaveBeenCalledExactlyOnceWith(request, event);
  });
  it('answers a page call with a readable 401 when the session has expired (FID-102)', async () => {
    protect.mockReturnValue(Response.redirect('https://auth.example.test/', 307));
    const call = (path: string, mode: string) =>
      proxy(
        new NextRequest(`https://example.test${path}`, { headers: { 'sec-fetch-mode': mode } }),
        event,
      );
    const expired = await call('/horaires/api', 'cors');
    expect(expired?.status).toBe(401);
    expect(expired?.headers.get('location')).toBeNull();
    expect(await expired?.json()).toMatchObject({ code: 'SESSION_EXPIRED' });
    expect((await call('/horaires', 'cors'))?.status).toBe(307);
    expect((await call('/horaires/api', 'navigate'))?.status).toBe(307);
  });
  it('shows the public page at the root to a visitor without session (FID-103)', async () => {
    protect.mockReturnValue(Response.redirect('https://auth.example.test/', 307));
    const visitor = await proxy(new NextRequest('https://example.test/'), event);
    expect(visitor?.status).toBe(307);
    expect(visitor?.headers.get('location')).toBe('https://example.test/fideleoo');
    expect(visitor?.headers.get('cache-control')).toBe('no-store');
    // Une page précise garde la connexion : le commerçant revient où il voulait aller.
    const deep = await proxy(new NextRequest('https://example.test/caisses'), event);
    expect(deep?.headers.get('location')).toBe('https://auth.example.test/');
    protect.mockReturnValue(new Response(null, { status: 200 }));
    expect((await proxy(new NextRequest('https://example.test/'), event))?.status).toBe(200);
  });
  it('lets the join form start the customer sign-in without a Staff session (FID-88)', async () => {
    const request = new NextRequest(`https://example.test/join/${id}/sign-in`, {
      method: 'POST',
    });
    expect((await proxy(request, event))?.status).toBe(200);
    expect(protect).not.toHaveBeenCalled();
  });
  it('keeps terminal activation as a public POST', async () => {
    const request = new NextRequest('https://example.test/caisse/api/activation', {
      method: 'POST',
    });
    expect((await proxy(request, event))?.status).toBe(200);
    expect(protect).not.toHaveBeenCalled();
  });
  it.each([
    ['GET', '/operations/api/contexts'],
    ['POST', '/operations/api/qr'],
    ['POST', '/operations/api/activity'],
    ['POST', '/operations/api/fulfillment'],
    // FID-95 : remise par code de retrait, oubliée de la liste des routes de la caisse.
    ['POST', '/operations/api/counter-redemption'],
    ['POST', '/caisse/api/sortie'],
  ])('lets an activated terminal reach %s %s', async (method, path) => {
    const request = new NextRequest(`https://example.test${path}`, {
      method,
      headers: { cookie: terminalCookie },
    });
    expect((await proxy(request, event))?.status).toBe(200);
    expect(protect).not.toHaveBeenCalled();
  });
  it.each([
    ['GET', '/operations', terminalCookie],
    ['GET', '/settings', terminalCookie],
    ['GET', '/caisses', terminalCookie],
    ['POST', '/caisses/api', terminalCookie],
    ['PUT', '/avis-google/api', terminalCookie],
    ['GET', '/resultats/api', terminalCookie],
    ['PUT', '/relances/api', terminalCookie],
    ['POST', '/messages/api', terminalCookie],
    ['GET', '/invitations/api', terminalCookie],
    ['GET', '/operations/api/contexts', 'fideleo_terminal=not-a-credential'],
    ['POST', '/operations/api/qr', ''],
    ['PUT', '/operations/api/qr', terminalCookie],
  ])('keeps %s %s behind WorkOS for a terminal', async (method, path, cookie) => {
    const request = new NextRequest(`https://example.test${path}`, {
      method,
      headers: cookie ? { cookie } : {},
    });
    expect((await proxy(request, event))?.status).toBe(401);
    expect(protect).toHaveBeenCalledExactlyOnceWith(request, event);
  });
  it('does not exempt a Next Server Action on anonymous search', async () => {
    const request = new NextRequest('https://example.test/discover/api/search', {
      method: 'POST',
      headers: { 'Next-Action': 'action' },
    });
    expect((await proxy(request, event))?.status).toBe(401);
    expect(protect).toHaveBeenCalledExactlyOnceWith(request, event);
  });
});
