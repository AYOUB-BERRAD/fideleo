import { describe, expect, it } from 'vitest';
import { validateAuthorizationCallback } from './oauth';

describe('Customer OAuth callback', () => {
  const now = new Date('2026-09-14T12:05:00.000Z');
  const request = {
    state: 'expected-state',
    codeVerifier: 'v'.repeat(64),
    createdAt: '2026-09-14T12:00:00.000Z',
  };

  it('returns the Expo-generated PKCE verifier for a matching state', () => {
    expect(
      validateAuthorizationCallback(
        request,
        {
          type: 'success',
          params: { code: 'authorization-code', state: 'expected-state' },
        },
        now,
      ),
    ).toEqual({ code: 'authorization-code', codeVerifier: 'v'.repeat(64) });
  });

  it('builds the configured native deep-link callback', async () => {
    const { createCustomerRedirectUri } = await import('./oauth');
    expect(createCustomerRedirectUri(({ scheme, path }) => `${scheme}://${path}`)).toBe(
      'fideleo://auth/callback',
    );
  });

  it.each([
    { type: 'success', params: { code: 'authorization-code', state: 'wrong-state' } },
    { type: 'success', params: { code: '', state: 'expected-state' } },
    { type: 'error', params: { error: 'access_denied', state: 'expected-state' } },
    { type: 'cancel', params: {} },
  ])('rejects an invalid callback without exchanging a code', (result) => {
    expect(() => validateAuthorizationCallback(request, result as never, now)).toThrow(
      'authorization callback is invalid',
    );
  });

  it('rejects a callback whose PKCE verifier is missing or truncated', () => {
    for (const codeVerifier of [undefined, 'short']) {
      expect(() =>
        validateAuthorizationCallback(
          { ...request, codeVerifier },
          {
            type: 'success',
            params: { code: 'authorization-code', state: 'expected-state' },
          },
          now,
        ),
      ).toThrow('authorization callback is invalid');
    }
  });

  it('rejects an expired or future authorization transaction', () => {
    const callback = {
      type: 'success' as const,
      params: { code: 'authorization-code', state: 'expected-state' },
    };
    for (const createdAt of ['2026-09-14T11:54:59.000Z', '2026-09-14T12:05:01.000Z']) {
      expect(() => validateAuthorizationCallback({ ...request, createdAt }, callback, now)).toThrow(
        'authorization callback is invalid',
      );
    }
  });
});
