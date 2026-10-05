import { describe, expect, it } from 'vitest';
import { parseFideleoDeepLink } from './deep-links';

describe('strict Fideleo deep links', () => {
  it.each([
    ['fideleo://home', { kind: 'HOME' }],
    [
      'fideleo://discover/ABCDEFAB-1234-4234-8234-ABCDEFABCDEF',
      { kind: 'DISCOVER', tenantId: 'abcdefab-1234-4234-8234-abcdefabcdef' },
    ],
    ['fideleo://profile', { kind: 'PROFILE' }],
    ['fideleo://notifications', { kind: 'NOTIFICATIONS' }],
    [
      'fideleo://loyalty/00000000-0000-4000-8000-000000000001',
      { kind: 'LOYALTY', membershipId: '00000000-0000-4000-8000-000000000001' },
    ],
  ])('accepts %s', (url, expected) => {
    expect(parseFideleoDeepLink(url)).toEqual(expected);
  });

  it.each([
    'https://evil.example/path',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'fideleo://open?url=https://evil.example',
    'fideleo://loyalty/not-a-uuid',
    'fideleo://discover/not-a-uuid',
    'fideleo://discover/abcdefab-1234-4234-8234-abcdefabcdef?join=true',
    'fideleo://discover/abcdefab-1234-4234-8234-abcdefabcdef#join',
    'fideleo://closure',
    'fideleo://erasure',
  ])('fails closed for %s', (url) => {
    expect(parseFideleoDeepLink(url)).toEqual({ kind: 'INVALID' });
  });
});
