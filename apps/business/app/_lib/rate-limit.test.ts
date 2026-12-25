import { describe, expect, it } from 'vitest';
import { clientAddress, RateLimiter } from './rate-limit';

describe('public form rate limit (FID-99)', () => {
  it('trusts only the address added by the front proxy', () => {
    expect(clientAddress(new Headers({ 'x-forwarded-for': '1.2.3.4, 203.0.113.7' }))).toBe(
      '203.0.113.7',
    );
    expect(clientAddress(new Headers())).toBe('inconnue');
  });

  it('counts per address and starts again each minute', () => {
    const limiter = new RateLimiter(2);
    expect([1, 2, 3].map(() => limiter.accept('a', 0))).toEqual([true, true, false]);
    expect(limiter.accept('b', 0)).toBe(true);
    expect(limiter.accept('a', 60_000)).toBe(true);
  });
});
