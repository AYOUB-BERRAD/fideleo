import { describe, expect, it } from 'vitest';
import { decodeRewardCursor } from './rewards';

describe('reward cursor', () => {
  it('round-trips a stable created_at/id cursor', () => {
    const cursor = Buffer.from(
      JSON.stringify({
        createdAt: '2026-09-19T12:00:00.000Z',
        id: '00000000-0000-4000-8000-000000000001',
      }),
    ).toString('base64url');
    expect(decodeRewardCursor(cursor)).toEqual({
      createdAt: new Date('2026-09-19T12:00:00.000Z'),
      id: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('rejects malformed pagination state', () => {
    expect(() => decodeRewardCursor('not-json')).toThrowError(
      expect.objectContaining({ code: 'REWARD_INVALID' }),
    );
  });
});
