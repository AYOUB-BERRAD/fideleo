import type { CustomerChallenges, CustomerLoyalty, CustomerStreaks } from './api';
import { formatCustomerDate, translate, type CustomerLocale } from './i18n';

export const CUSTOMER_TIER_HISTORY_LIMIT = 20;

export type CustomerTierViewModel = {
  title: string;
  qualifyingLabel: string;
  windowLabel: string;
  benefits: readonly string[];
  nextLabel: string;
  history: readonly string[];
};

export function customerTierViewModel(
  tier: CustomerLoyalty['tier'],
  locale: CustomerLocale,
): CustomerTierViewModel {
  return {
    title: tier.current
      ? `${translate(locale, 'currentTier')} : ${tier.current.name}`
      : translate(locale, 'noCurrentTier'),
    qualifyingLabel: `${tier.qualifyingUnits} ${translate(locale, 'qualifyingUnits')}`,
    windowLabel: `${translate(locale, 'rollingWindow')} : ${tier.windowDays} ${translate(locale, 'days')}`,
    benefits:
      tier.current?.benefits.map(
        (benefit) =>
          `${translate(locale, 'rewardBenefit')} ${benefit.rewardVersionId}${
            benefit.expiresAfterDays === null
              ? ` ${translate(locale, 'noConfiguredExpiry')}`
              : ` ${translate(locale, 'validFor')} ${benefit.expiresAfterDays} ${translate(locale, 'days')}`
          }`,
      ) ?? [],
    nextLabel: tier.next
      ? `${translate(locale, 'nextTier')} : ${tier.next.name}, ${tier.unitsToNext ?? '0'} ${translate(locale, 'remainingUnits')}`
      : translate(locale, 'noHigherTier'),
    history: tier.history
      .slice(0, CUSTOMER_TIER_HISTORY_LIMIT)
      .map(
        (assignment) =>
          `${assignment.tierName} · ${formatCustomerDate(assignment.startsAt, locale)} — ${
            assignment.endsAt
              ? formatCustomerDate(assignment.endsAt, locale)
              : translate(locale, 'current')
          } · ${assignment.qualifyingUnits} ${translate(locale, 'qualifyingUnits')}`,
      ),
  };
}

export type CustomerChallengeViewModel = {
  id: string;
  title: string;
  condition: string;
  period: string;
  status: string;
  reward: string;
  warning: string | null;
};

export function customerChallengeViewModels(
  view: CustomerChallenges,
  locale: CustomerLocale,
): CustomerChallengeViewModel[] {
  return view.items.map((item) => {
    const lifecycle =
      item.state === 'UPCOMING'
        ? translate(locale, 'upcoming')
        : item.state === 'ACTIVE'
          ? translate(locale, 'active')
          : translate(locale, 'ended');
    return {
      id: item.id,
      title: item.name,
      condition: `${translate(
        locale,
        item.metric === 'ACTIVITY_COUNT' ? 'activityMetric' : 'earnedUnitsMetric',
      )} : ${item.progress} / ${item.target}`,
      period: `${formatCustomerDate(item.startsAt, locale)} → ${formatCustomerDate(item.endsAt, locale)}`,
      status: item.completedAt
        ? `${lifecycle} · ${translate(locale, 'completedOn')} ${formatCustomerDate(item.completedAt, locale)}`
        : lifecycle,
      reward:
        [
          item.bonusUnits !== '0'
            ? `${translate(locale, 'plannedBonus')} : ${item.bonusUnits} ${translate(locale, 'units')}`
            : null,
          item.rewardVersionId
            ? `${translate(locale, 'plannedReward')} : ${item.rewardVersionId}`
            : null,
        ]
          .filter(Boolean)
          .join(' · ') || translate(locale, 'noConfiguredBonus'),
      warning: item.disqualifiedAt
        ? `${translate(locale, 'disqualifiedAfterCorrection')} ${formatCustomerDate(item.disqualifiedAt, locale)}${
            item.rewardRevoked ? ` · ${translate(locale, 'rewardRevoked')}` : ''
          }`
        : item.rewardRevoked
          ? translate(locale, 'rewardRevoked')
          : null,
    };
  });
}

export type CustomerStreakViewModel = {
  id: string;
  title: string;
  period: string;
  current: string;
  series: string;
  deadline: string;
  history: readonly string[];
  reviews: readonly string[];
  reviewCountLabel: string | null;
};

export function customerStreakViewModels(
  view: CustomerStreaks,
  locale: CustomerLocale,
): CustomerStreakViewModel[] {
  return view.items.map((item) => ({
    id: item.id,
    title: item.name,
    period: `${translate(locale, item.period === 'DAILY' ? 'daily' : 'weeklyMonday')} · ${item.timezone}`,
    current: `${item.currentPeriodStartLocal} · ${translate(
      locale,
      item.currentPeriodSuccess ? 'currentPeriodSuccess' : 'noCurrentPeriodSuccess',
    )}`,
    series: `${item.consecutiveSuccesses} ${translate(locale, 'consecutiveSuccesses')} · ${translate(locale, 'record')} ${item.longestStreak}${
      item.seriesStartedOn
        ? ` · ${translate(locale, 'seriesStartedOn')} ${item.seriesStartedOn}`
        : ''
    }${
      item.lastBreakPeriodStartLocal
        ? ` · ${translate(locale, 'lastBreak')} ${item.lastBreakPeriodStartLocal}`
        : ''
    }`,
    deadline: `${translate(locale, 'nextLocalDeadline')} : ${formatCustomerDate(
      item.currentPeriodEndsAt,
      locale,
      item.timezone,
    )}`,
    history: item.history.map(
      (period) =>
        `${period.periodStartLocal} · ${translate(locale, period.success ? 'success' : 'break')} · ${translate(locale, 'series')} ${period.consecutiveSuccesses}`,
    ),
    reviews: item.lateReviews.map(
      (review) =>
        `${translate(locale, 'pendingReview')} ${review.periodStartLocal}, ${translate(locale, 'receivedOn')} ${formatCustomerDate(review.receivedAt, locale)}`,
    ),
    reviewCountLabel:
      item.pendingReviewCount > 0
        ? `${translate(locale, 'pendingReviewTotal')} : ${item.pendingReviewCount} · ${item.lateReviews.length} ${translate(locale, 'reviewDetailsShown')}`
        : null,
  }));
}

export function historicalStreakReviews(view: CustomerStreaks, locale: CustomerLocale): string[] {
  return view.historicalLateReviews.map(
    (review) =>
      `${translate(locale, 'historicalPendingReview')} ${review.periodStartLocal}, ${translate(locale, 'receivedOn')} ${formatCustomerDate(review.receivedAt, locale)}`,
  );
}

export function historicalStreakReviewCountLabel(
  view: CustomerStreaks,
  locale: CustomerLocale,
): string | null {
  return view.historicalPendingReviewCount > 0
    ? `${translate(locale, 'historicalPendingReviewTotal')} : ${view.historicalPendingReviewCount} · ${view.historicalLateReviews.length} ${translate(locale, 'reviewDetailsShown')}`
    : null;
}
