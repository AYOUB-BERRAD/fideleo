import { describe, expect, it } from 'vitest';
import { simulateChallenge, simulateStreak, simulateTier } from './simulation';
import type { EngagementSimulationError } from './simulation';
import type { ChallengeDefinition } from './challenge';
import type { StreakRuleDefinition } from './streak';
import type { TierDefinition } from './tier';

const tenantId = '00000000-0000-4000-8000-000000000001';
const versionId = '00000000-0000-4000-8000-000000000002';

function tier(rank: number, name: string, threshold: bigint): TierDefinition {
  return {
    id: `00000000-0000-4000-8000-00000000000${rank + 2}`,
    tenantId,
    programVersionId: versionId,
    rank,
    name,
    threshold,
    windowDays: 365,
    benefits: [],
  };
}

const challenge: ChallengeDefinition = {
  id: '00000000-0000-4000-8000-000000000010',
  tenantId,
  programVersionId: versionId,
  name: 'Trois visites',
  metric: 'ACTIVITY_COUNT',
  target: 3n,
  startsAt: new Date('2026-10-01T00:00:00Z'),
  endsAt: new Date('2026-11-01T00:00:00Z'),
  bonusUnits: 10n,
  rewardVersionId: null,
  rewardExpiresAfterDays: null,
};

const streak: StreakRuleDefinition = {
  id: '00000000-0000-4000-8000-000000000020',
  tenantId,
  programVersionId: versionId,
  name: 'Trois semaines',
  period: 'WEEKLY',
  timezone: 'Europe/Paris',
  targetPeriods: 3,
  bonusUnits: 20n,
};

describe('engagement dry-run simulation', () => {
  it('selects the current and next tier without mutating definitions', () => {
    const definitions = [tier(1, 'Bronze', 0n), tier(2, 'Or', 100n)];
    const before = structuredClone(definitions);
    const first = simulateTier(definitions, 75n);
    const second = simulateTier(definitions, 75n);
    expect(first).toEqual(second);
    expect(first.current?.name).toBe('Bronze');
    expect(first.next?.name).toBe('Or');
    expect(first.unitsToNext).toBe(25n);
    expect(definitions).toEqual(before);
  });

  it.each([
    ['UPCOMING', '2026-09-30T23:59:59Z', 0n, false],
    ['ACTIVE', '2026-10-15T12:00:00Z', 3n, true],
    ['ENDED', '2026-11-01T00:00:00Z', 0n, false],
  ] as const)(
    'simulates a %s challenge instant without granting',
    (state, at, progress, completed) => {
      const result = simulateChallenge(challenge, {
        occurredAt: new Date(at),
        activityCount: 3n,
        earnedUnits: 999n,
      });
      expect(result).toMatchObject({ state, progress, completed, wouldGrantBonus: completed });
      expect(result.explanations.join(' ')).toContain('no ledger credit');
    },
  );

  it('uses Monday local periods, detects breaks, and remains deterministic across DST', () => {
    const periods = [
      { periodStartLocal: '2026-10-19', success: true },
      { periodStartLocal: '2026-10-26', success: true },
      { periodStartLocal: '2026-11-02', success: false },
      { periodStartLocal: '2026-11-09', success: true },
      { periodStartLocal: '2026-11-16', success: true },
      { periodStartLocal: '2026-11-23', success: true },
    ];
    const first = simulateStreak(streak, periods);
    expect(simulateStreak(streak, periods)).toEqual(first);
    expect(first).toMatchObject({
      consecutiveSuccesses: 3,
      longestStreak: 3,
      targetReached: true,
      targetReachedOn: '2026-11-23',
      lastBreakPeriodStartLocal: '2026-11-02',
      wouldGrantBonus: true,
    });
  });

  it('rejects non-Monday weekly inputs and duplicate periods', () => {
    expect(() =>
      simulateStreak(streak, [{ periodStartLocal: '2026-10-20', success: true }]),
    ).toThrowError(
      expect.objectContaining<Partial<EngagementSimulationError>>({
        code: 'ENGAGEMENT_SIMULATION_INVALID',
      }),
    );
    expect(() =>
      simulateStreak(streak, [
        { periodStartLocal: '2026-10-19', success: true },
        { periodStartLocal: '2026-10-19', success: true },
      ]),
    ).toThrowError(
      expect.objectContaining<Partial<EngagementSimulationError>>({
        code: 'ENGAGEMENT_SIMULATION_INVALID',
      }),
    );
  });

  it('reports the first missing local period as the break', () => {
    const daily = { ...streak, period: 'DAILY' as const };
    expect(
      simulateStreak(daily, [
        { periodStartLocal: '2026-10-01', success: true },
        { periodStartLocal: '2026-10-03', success: true },
      ]),
    ).toMatchObject({
      consecutiveSuccesses: 1,
      lastBreakPeriodStartLocal: '2026-10-02',
    });
  });
});
