import { NextRequest, type NextFetchEvent } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { protect } = vi.hoisted(() => ({ protect: vi.fn() }));
vi.mock('@workos-inc/authkit-nextjs', () => ({ authkitProxy: () => protect }));
import proxy from './proxy';
const event = {} as NextFetchEvent;
const id = '11111111-1111-4111-8111-111111111111';
const documents = ['/fideleo', '/fideleo/', '/robots.txt', '/sitemap.xml', '/favicon.svg'];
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
];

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
    ['GET', '/fideleo/api'],
    ['GET', '/fideleo-admin'],
    ['GET', '/fideleo/demo'],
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
    ['GET', '/join'],
    ['GET', '/join/not-a-uuid'],
    ['GET', `/join/${id}/private`],
    ['GET', `/join/${id}/carte/extra`],
  ])('%s %s retains the private guard', async (method, path) => {
    const request = new NextRequest(`https://example.test${path}`, { method });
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
