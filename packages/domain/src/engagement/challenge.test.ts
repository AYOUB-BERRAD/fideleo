import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validateChallengeDefinitions, type ChallengeError } from './challenge';

const challenge = () => ({
  id: randomUUID(),
  tenantId: randomUUID(),
  programVersionId: randomUUID(),
  name: 'Deux visites en janvier',
  metric: 'ACTIVITY_COUNT' as const,
  target: 2n,
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-02-01T00:00:00.000Z'),
  bonusUnits: 10n,
  rewardVersionId: null,
  rewardExpiresAfterDays: null,
});

describe('dated challenge definitions', () => {
  it('accepts a bounded semi-open dated challenge', () => {
    expect(() => validateChallengeDefinitions([challenge()])).not.toThrow();
  });

  it('rejects reversed periods, bigint overflow and orphan reward expiry', () => {
    for (const invalid of [
      { ...challenge(), endsAt: new Date('2026-01-01T00:00:00.000Z') },
      { ...challenge(), target: 9_223_372_036_854_775_808n },
      { ...challenge(), rewardExpiresAfterDays: 30 },
    ]) {
      expect(() => validateChallengeDefinitions([invalid])).toThrowError(
        expect.objectContaining<Partial<ChallengeError>>({ code: 'CHALLENGE_INVALID' }),
      );
    }
  });
});
