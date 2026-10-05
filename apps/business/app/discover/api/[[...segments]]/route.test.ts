import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';
const context = (segments: string[]) => ({ params: Promise.resolve({ segments }) });
describe('anonymous directory proxy boundary', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('forwards only the public operation and body, stripping credentials, cookies and untrusted URL', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ items: [], nextCursor: null, asOf: '2026-10-05T12:00:00Z' }),
      );
    vi.stubGlobal('fetch', fetcher);
    const body = JSON.stringify({
      nearby: { latitude: 34, longitude: -6, radiusKm: 5, consent: true },
    });
    const response = await POST(
      new Request('http://web.test/discover/api/search?url=https://evil.test', {
        method: 'POST',
        headers: { authorization: 'Bearer private', cookie: 'session=private' },
        body,
      }),
      context(['search']),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(
      (process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1') + '/public/directory/search',
    );
    expect(init.body).toBe(body);
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(init.cache).toBe('no-store');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it.each([
    ['tenants', 'private'],
    ['search', 'extra'],
    ['..', 'directory'],
    ['stores', 'bad'],
  ])('rejects unapproved path %j without forwarding', async (...segments) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect((await GET(new Request('http://web.test/discover/api'), context(segments))).status).toBe(
      404,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('limits body size and fails closed on network errors', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetcher);
    expect(
      (
        await POST(
          new Request('http://web.test/discover/api/search', {
            method: 'POST',
            body: 'x'.repeat(8193),
          }),
          context(['search']),
        )
      ).status,
    ).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
    const response = await POST(
      new Request('http://web.test/discover/api/search', { method: 'POST', body: '{}' }),
      context(['search']),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
