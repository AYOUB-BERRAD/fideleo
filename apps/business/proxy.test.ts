import { describe, it, expect, vi } from 'vitest';
import { NextRequest, type NextFetchEvent } from 'next/server';
const guarded = vi.hoisted(() => vi.fn(() => new Response('Private guard', { status: 401 })));
vi.mock('@workos-inc/authkit-nextjs', () => ({ authkitProxy: () => guarded }));
import proxy from './proxy';
const event = {} as NextFetchEvent;
describe('public pages bypass only their exact read and search operations', () => {
  it.each([
    ['GET', '/discover'],
    ['HEAD', '/discover/'],
    ['GET', '/discover/merchants/11111111-1111-4111-8111-111111111111'],
    ['POST', '/discover/api/search'],
  ])('%s %s is anonymous', async (method, path) => {
    const response = await proxy(new NextRequest('http://web.test' + path, { method }), event);
    expect(response).toHaveProperty('status', 200);
  });
  it.each([
    ['POST', '/discover'],
    ['GET', '/discover/private'],
    ['PUT', '/discover/api/search'],
    ['GET', '/directory-settings'],
    ['GET', '/discover-evil'],
  ])('%s %s retains private guard', async (method, path) => {
    const response = await proxy(new NextRequest('http://web.test' + path, { method }), event);
    expect(response).toHaveProperty('status', 401);
  });
  it('does not exempt a Next server action even on the search endpoint', async () => {
    expect(
      await proxy(
        new NextRequest('http://web.test/discover/api/search', {
          method: 'POST',
          headers: { 'next-action': 'action' },
        }),
        event,
      ),
    ).toHaveProperty('status', 401);
  });
});
