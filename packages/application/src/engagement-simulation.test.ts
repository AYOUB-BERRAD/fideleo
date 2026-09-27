import type {
  ChallengeDefinition,
  ProgramVersionSnapshot,
  StreakRuleDefinition,
  TierDefinition,
} from '@fideleo/domain';
import { describe, expect, it, vi } from 'vitest';
import { SimulateEngagementDraft, type EngagementSimulationSource } from './engagement-simulation';

const tenantId = '00000000-0000-4000-8000-000000000001';
const programId = '00000000-0000-4000-8000-000000000002';
const versionId = '00000000-0000-4000-8000-000000000003';
const challengeId = '00000000-0000-4000-8000-000000000004';
const streakId = '00000000-0000-4000-8000-000000000005';

function snapshot(status: 'DRAFT' | 'PUBLISHED' | 'RETIRED' = 'DRAFT'): ProgramVersionSnapshot {
  const createdAt = new Date('2026-09-27T00:00:00Z');
  return {
    version: {
      id: versionId,
      tenantId,
      programId,
      version: 2,
      mode: 'POINTS',
      status,
      timezone: 'Europe/Paris',
      effectiveFrom: createdAt,
      expiresAfterDays: null,
      createdAt,
      updatedAt: createdAt,
      publishedAt: status === 'DRAFT' ? null : createdAt,
      retiredAt: status === 'RETIRED' ? createdAt : null,
    },
    rules: [],
  };
}

function source(status: 'DRAFT' | 'PUBLISHED' | 'RETIRED' = 'DRAFT') {
  const tier: TierDefinition = {
    id: '00000000-0000-4000-8000-000000000006',
    tenantId,
    programVersionId: versionId,
    rank: 1,
    name: 'Bronze',
    threshold: 0n,
    windowDays: 365,
    benefits: [],
  };
  const challenge: ChallengeDefinition = {
    id: challengeId,
    tenantId,
    programVersionId: versionId,
    name: 'Deux achats',
    metric: 'ACTIVITY_COUNT',
    target: 2n,
    startsAt: new Date('2026-10-01T00:00:00Z'),
    endsAt: new Date('2026-11-01T00:00:00Z'),
    bonusUnits: 5n,
    rewardVersionId: null,
    rewardExpiresAfterDays: null,
  };
  const streak: StreakRuleDefinition = {
    id: streakId,
    tenantId,
    programVersionId: versionId,
    name: 'Deux jours',
    period: 'DAILY',
    timezone: 'Europe/Paris',
    targetPeriods: 2,
    bonusUnits: 3n,
  };
  return {
    getVersion: vi.fn(async () => snapshot(status)),
    listTiers: vi.fn(async () => [tier]),
    listChallenges: vi.fn(async () => [challenge]),
    listStreaks: vi.fn(async () => [streak]),
  } satisfies EngagementSimulationSource;
}

describe('SimulateEngagementDraft', () => {
  it('is deterministic and delegates only to read sources', async () => {
    const gateway = source();
    const operation = new SimulateEngagementDraft(gateway);
    const command = {
      tenantId,
      programId,
      versionId,
      tier: { qualifyingUnits: 12n },
      challenge: {
        challengeDefinitionId: challengeId,
        occurredAt: new Date('2026-10-15T00:00:00Z'),
        activityCount: 2n,
        earnedUnits: 7n,
      },
      streak: {
        streakRuleId: streakId,
        periods: [
          { periodStartLocal: '2026-10-24', success: true },
          { periodStartLocal: '2026-10-25', success: true },
        ],
      },
    } as const;
    const first = await operation.execute(command);
    const second = await operation.execute(command);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      tier: { current: { name: 'Bronze' } },
      challenge: { completed: true },
      streak: { targetReached: true },
    });
    expect(gateway.getVersion).toHaveBeenCalledTimes(2);
  });

  it.each(['PUBLISHED', 'RETIRED'] as const)(
    'rejects %s versions before definition reads',
    async (status) => {
      const gateway = source(status);
      await expect(
        new SimulateEngagementDraft(gateway).execute({ tenantId, programId, versionId }),
      ).rejects.toMatchObject({ code: 'ENGAGEMENT_SIMULATION_NOT_DRAFT' });
      expect(gateway.listTiers).not.toHaveBeenCalled();
      expect(gateway.listChallenges).not.toHaveBeenCalled();
      expect(gateway.listStreaks).not.toHaveBeenCalled();
    },
  );

  it('rejects cross-version definition ids', async () => {
    const gateway = source();
    await expect(
      new SimulateEngagementDraft(gateway).execute({
        tenantId,
        programId,
        versionId,
        challenge: {
          challengeDefinitionId: '00000000-0000-4000-8000-000000000099',
          occurredAt: new Date('2026-10-15T00:00:00Z'),
          activityCount: 1n,
          earnedUnits: 1n,
        },
      }),
    ).rejects.toMatchObject({ code: 'ENGAGEMENT_SIMULATION_INVALID' });
  });
});
