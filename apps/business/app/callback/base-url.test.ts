import { describe, expect, it } from 'vitest';
import { callbackBaseUrl } from './base-url';

describe('callbackBaseUrl', () => {
  it('keeps the exact host of the declared AuthKit redirect URI', () => {
    expect(callbackBaseUrl('http://127.0.0.1:3000/callback')).toBe('http://127.0.0.1:3000');
    expect(callbackBaseUrl('https://pro.fideleoo.ma/callback')).toBe('https://pro.fideleoo.ma');
  });

  it('falls back to the request URL when the redirect URI is missing or invalid', () => {
    expect(callbackBaseUrl(undefined)).toBeUndefined();
    expect(callbackBaseUrl('')).toBeUndefined();
    expect(callbackBaseUrl('not a url')).toBeUndefined();
  });
});
