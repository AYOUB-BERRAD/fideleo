import { describe, expect, it } from 'vitest';
import type { CustomerChallenges, CustomerLoyalty, CustomerStreaks } from './api';
import {
  customerChallengeViewModels,
  customerStreakViewModels,
  customerTierViewModel,
  historicalStreakReviews,
} from './customer-engagement-view';

const membershipId = '00000000-0000-4000-8000-000000000001';
const programVersionId = '00000000-0000-4000-8000-000000000002';

describe('Customer engagement presentation', () => {
  it('presents current, next, no-tier, benefits and bounded assignment history', () => {
    const tier: CustomerLoyalty['tier'] = {
      membershipId,
      programId: '00000000-0000-4000-8000-000000000003',
      programVersionId,
      qualifyingUnits: '75',
      windowDays: 365,
      current: {
        id: '00000000-0000-4000-8000-000000000004',
        programVersionId,
        rank: 1,
        name: 'Bronze',
        threshold: '0',
        windowDays: 365,
        benefits: [
          {
            type: 'REWARD_GRANT',
            rewardVersionId: '00000000-0000-4000-8000-000000000005',
            expiresAfterDays: 30,
          },
        ],
      },
      next: {
        id: '00000000-0000-4000-8000-000000000006',
        programVersionId,
        rank: 2,
        name: 'Or',
        threshold: '100',
        windowDays: 365,
        benefits: [],
      },
      unitsToNext: '25',
      history: [
        {
          id: '00000000-0000-4000-8000-000000000007',
          programVersionId,
          tierDefinitionId: '00000000-0000-4000-8000-000000000004',
          startsAt: '2026-01-01T00:00:00Z',
          endsAt: null,
          qualifyingUnits: '75',
        },
      ],
    };
    expect(customerTierViewModel(tier, 'fr')).toMatchObject({
      title: 'Niveau actuel : Bronze',
      nextLabel: 'Prochain niveau : Or, encore 25 unités',
    });
    expect(customerTierViewModel(tier, 'fr').benefits[0]).toContain('30 jours');
    expect(customerTierViewModel({ ...tier, current: null }, 'fr').title).toBe(
      'Aucun niveau actuel',
    );
  });

  it('presents every challenge state, compensation and revoked reward', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000010',
      programVersionId,
      name: 'Deux achats',
      metric: 'ACTIVITY_COUNT' as const,
      target: '2',
      startsAt: '2026-10-01T00:00:00Z',
      endsAt: '2026-11-01T00:00:00Z',
      bonusUnits: '10',
      rewardVersionId: null,
      rewardExpiresAfterDays: null,
      progress: '1',
      completedAt: null,
      disqualifiedAt: null,
      rewardRevoked: false,
    };
    const view: CustomerChallenges = {
      membershipId,
      programVersionId,
      items: [
        { ...base, id: '00000000-0000-4000-8000-000000000011', state: 'UPCOMING' },
        { ...base, id: '00000000-0000-4000-8000-000000000012', state: 'ACTIVE' },
        { ...base, id: '00000000-0000-4000-8000-000000000013', state: 'ENDED' },
        {
          ...base,
          id: '00000000-0000-4000-8000-000000000014',
          state: 'ENDED',
          completedAt: '2026-10-15T00:00:00Z',
          disqualifiedAt: '2026-10-16T00:00:00Z',
          rewardRevoked: true,
        },
      ],
    };
    const models = customerChallengeViewModels(view, 'fr');
    expect(models.map((item) => item.status)).toEqual([
      'À venir',
      'En cours',
      'Terminé',
      expect.stringContaining('Complété'),
    ]);
    expect(models[3]?.warning).toContain('droit Reward révoqué');
  });

  it('presents daily/weekly streaks, breaks and current/historical pending reviews', () => {
    const lateReview = {
      id: '00000000-0000-4000-8000-000000000021',
      activityId: '00000000-0000-4000-8000-000000000022',
      periodStartLocal: '2026-10-19',
      periodEndsAt: '2026-10-26T00:00:00Z',
      receivedAt: '2026-10-28T01:00:00Z',
      status: 'PENDING' as const,
    };
    const view: CustomerStreaks = {
      membershipId,
      programVersionId,
      historicalPendingReviewCount: 1,
      historicalLateReviews: [
        {
          ...lateReview,
          streakRuleId: '00000000-0000-4000-8000-000000000023',
          programVersionId,
        },
      ],
      items: [
        {
          id: '00000000-0000-4000-8000-000000000023',
          programVersionId,
          name: 'Semaines régulières',
          period: 'WEEKLY',
          timezone: 'Europe/Paris',
          targetPeriods: 3,
          bonusUnits: '10',
          currentPeriodStartLocal: '2026-10-26',
          currentPeriodStartsAt: '2026-10-25T23:00:00Z',
          currentPeriodEndsAt: '2026-11-01T23:00:00Z',
          currentPeriodSuccess: false,
          consecutiveSuccesses: 2,
          longestStreak: 4,
          seriesStartedOn: '2026-10-12',
          lastBreakPeriodStartLocal: '2026-10-05',
          pendingReviewCount: 1,
          history: [
            {
              periodStartLocal: '2026-10-19',
              startsAt: '2026-10-18T22:00:00Z',
              endsAt: '2026-10-25T23:00:00Z',
              success: true,
              consecutiveSuccesses: 2,
              seriesStartedOn: '2026-10-12',
              firstSucceededAt: '2026-10-20T12:00:00Z',
              invalidatedAt: null,
            },
          ],
          lateReviews: [lateReview],
        },
      ],
    };
    const model = customerStreakViewModels(view, 'ar')[0]!;
    expect(model.period).toContain('semaine dès lundi');
    expect(model.series).toContain('dernière rupture');
    expect(model.deadline).toContain('Prochaine échéance locale');
    expect(model.reviews[0]).toContain('PENDING');
    expect(historicalStreakReviews(view, 'ar')).toHaveLength(1);
  });
});
