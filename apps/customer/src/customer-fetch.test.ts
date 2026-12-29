import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_REQUEST_TIMEOUT_MS, customerFetch } from './customer-fetch';
import { observeServerDate, serverNow } from './server-clock';

const now = Date.parse('2026-12-29T12:00:00.000Z');

describe('Customer API transport (FID-104)', () => {
  beforeEach(() => vi.useFakeTimers({ now }));
  afterEach(() => {
    observeServerDate(new Date().toUTCString());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('follows the server clock when the phone is wrong', async () => {
    const server = now - 10 * 60_000;
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('{}', { headers: { date: new Date(server).toUTCString() } }),
        ),
    );
    await customerFetch(new Request('https://api.test/v1/me'));
    expect(serverNow()).toBe(server);
    observeServerDate(null);
    expect(serverNow()).toBe(server);
    observeServerDate(new Date(now + 1_000).toUTCString());
    expect(serverNow()).toBe(now);
  });

  it('gives up on a silent network instead of waiting forever', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_request: Request, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      ),
    );
    const response = expect(customerFetch(new Request('https://api.test/v1/me'))).rejects.toThrow(
      'aborted',
    );
    await vi.advanceTimersByTimeAsync(CUSTOMER_REQUEST_TIMEOUT_MS);
    await response;
  });
});
