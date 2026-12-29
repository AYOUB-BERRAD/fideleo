import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from './api-fetch';

afterEach(() => vi.unstubAllGlobals());

describe('API injoignable (FID-103)', () => {
  it('rend un 503 lisible quand l’API ne répond pas', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const response = await apiFetch('http://api.test/v1');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'API_UNAVAILABLE' });
  });

  it('laisse passer la réponse de l’API avec un délai maximal', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await apiFetch('http://api.test/v1', { method: 'POST' })).status).toBe(409);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
