import { describe, expect, it } from 'vitest';
import { assertRewardGrantUsable, createRewardGrant, rewardGrantValidity } from './grant';

const ids = {
  id: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  membershipId: '00000000-0000-4000-8000-000000000003',
  rewardVersionId: '00000000-0000-4000-8000-000000000004',
};
const grantedAt = new Date('2026-09-20T10:00:00.000Z');
const expiresAt = new Date('2026-09-20T11:00:00.000Z');

function grant(expiry: Date | null = expiresAt) {
  return createRewardGrant({
    ...ids,
    sourceType: 'CHALLENGE',
    sourceRef: 'challenge:42',
    grantedAt,
    expiresAt: expiry,
    createdAt: grantedAt,
  });
}

describe('RewardGrant', () => {
  it('uses exact UTC boundaries and supports grants without expiry', () => {
    expect(rewardGrantValidity(grant(), new Date(grantedAt.getTime() - 1))).toBe('NOT_YET_VALID');
    expect(rewardGrantValidity(grant(), grantedAt)).toBe('VALID');
    expect(rewardGrantValidity(grant(), new Date(expiresAt.getTime() - 1))).toBe('VALID');
    expect(rewardGrantValidity(grant(), expiresAt)).toBe('EXPIRED');
    expect(rewardGrantValidity(grant(), new Date(expiresAt.getTime() + 1))).toBe('EXPIRED');
    expect(rewardGrantValidity(grant(null), new Date('2126-01-01T00:00:00.000Z'))).toBe('VALID');
  });

  it('rejects incoherent dates', () => {
    expect(() => grant(grantedAt)).toThrowError(
      expect.objectContaining({ code: 'REWARD_GRANT_INVALID' }),
    );
  });

  it('guards tenant, Membership, state and time without any reservation effect', () => {
    expect(() =>
      assertRewardGrantUsable(grant(), { ...ids, now: new Date('2026-09-20T10:30:00.000Z') }),
    ).not.toThrow();
    expect(() => assertRewardGrantUsable(grant(), { ...ids, now: expiresAt })).toThrowError(
      expect.objectContaining({ code: 'REWARD_GRANT_NOT_USABLE' }),
    );
    expect(() =>
      assertRewardGrantUsable(grant(), {
        tenantId: '00000000-0000-4000-8000-000000000099',
        membershipId: ids.membershipId,
        now: grantedAt,
      }),
    ).toThrowError(expect.objectContaining({ code: 'REWARD_GRANT_NOT_USABLE' }));
  });
});
