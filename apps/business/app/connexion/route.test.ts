import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({
  withAuth: vi.fn(async () => ({ accessToken: 'staff-session' })),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

describe('single sign-in entry (FID-101)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['an operator', 200, '/admin'],
    ['a merchant', 403, '/'],
    ['an expired session', 401, '/'],
    ['a failing API', 503, '/'],
  ])('sends %s (%i) to %s', async (_case, status, destination) => {
    const api = vi.fn<typeof fetch>(async () => Response.json({}, { status }));
    vi.stubGlobal('fetch', api);
    await expect(GET()).rejects.toThrow(new Error(`redirect:${destination}`));
    expect(api).toHaveBeenCalledOnce();
    expect(String(api.mock.calls[0]![0])).toMatch(/\/platform\/me$/u);
    expect(new Headers(api.mock.calls[0]![1]?.headers).get('authorization')).toBe(
      'Bearer staff-session',
    );
  });

  it('falls back to the merchant space when the API cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    await expect(GET()).rejects.toThrow(new Error('redirect:/'));
  });
});
