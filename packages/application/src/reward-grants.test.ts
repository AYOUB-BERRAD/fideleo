import { describe, expect, it } from 'vitest';
import { decodeRewardGrantCursor } from './reward-grants';

describe('reward grant application', () => {
  it('decodes the stable grant cursor', () => {
    const value = { grantedAt: '2026-09-20T10:00:00.000Z', id: crypto.randomUUID() };
    const cursor = Buffer.from(JSON.stringify(value)).toString('base64url');
    expect(decodeRewardGrantCursor(cursor)).toEqual({
      grantedAt: new Date(value.grantedAt),
      id: value.id,
    });
  });

  it('rejects malformed cursors', () => {
    expect(() => decodeRewardGrantCursor('not-json')).toThrowError(
      expect.objectContaining({ code: 'REWARD_GRANT_INVALID' }),
    );
  });
});
