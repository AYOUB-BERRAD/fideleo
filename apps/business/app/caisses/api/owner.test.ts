import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as directory } from '../../directory-settings/api/[[...segments]]/route';
import { GET as customers } from '../../customers/api/[[...segments]]/route';

const tenantId = '11111111-1111-4111-8111-111111111111';
const terminal = `fdt_${'C'.repeat(43)}`;

vi.mock('@workos-inc/authkit-nextjs', () => ({
  withAuth: vi.fn(async () => ({ accessToken: 'owner-session' })),
}));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: () => ({ value: terminal }) })),
}));

describe('owner routes on a browser also activated as a terminal (FID-95)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['directory-settings', directory],
    ['customers', customers],
  ])('%s uses the owner session, never the terminal', async (path, handler) => {
    const api = vi.fn<typeof fetch>(async () => Response.json({}));
    vi.stubGlobal('fetch', api);
    await handler(new Request(`http://business.test/${path}/api?tenantId=${tenantId}`), {
      params: Promise.resolve({}),
    } as never);
    expect(api).toHaveBeenCalledOnce();
    expect(new Headers(api.mock.calls[0]![1]?.headers).get('authorization')).toBe(
      'Bearer owner-session',
    );
  });
});
