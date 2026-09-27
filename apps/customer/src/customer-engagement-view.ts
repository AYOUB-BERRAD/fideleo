import type { CustomerChallenges, CustomerLoyalty, CustomerStreaks } from './api';
import { formatCustomerDate, type CustomerLocale } from './i18n';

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
    title: tier.current ? `Niveau actuel : ${tier.current.name}` : 'Aucun niveau actuel',
    qualifyingLabel: `${tier.qualifyingUnits} unités qualifiantes`,
    windowLabel: `Fenêtre glissante : ${tier.windowDays} jours`,
    benefits:
      tier.current?.benefits.map(
        (benefit) =>
          `Avantage Reward ${benefit.rewardVersionId}${
            benefit.expiresAfterDays === null
              ? ' sans expiration configurée'
              : ` valable ${benefit.expiresAfterDays} jours`
          }`,
      ) ?? [],
    nextLabel: tier.next
      ? `Prochain niveau : ${tier.next.name}, encore ${tier.unitsToNext ?? '0'} unités`
      : 'Aucun niveau supérieur configuré',
    history: tier.history.map(
      (assignment) =>
        `${formatCustomerDate(assignment.startsAt, locale)} — ${
          assignment.endsAt ? formatCustomerDate(assignment.endsAt, locale) : 'en cours'
        } · ${assignment.qualifyingUnits} unités qualifiantes`,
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
  return view.items.map((item) => ({
    id: item.id,
    title: item.name,
    condition: `${item.metric === 'ACTIVITY_COUNT' ? 'Activités' : 'Unités gagnées'} : ${item.progress} / ${item.target}`,
    period: `${formatCustomerDate(item.startsAt, locale)} → ${formatCustomerDate(item.endsAt, locale)}`,
    status: item.completedAt
      ? `Complété le ${formatCustomerDate(item.completedAt, locale)}`
      : item.state === 'UPCOMING'
        ? 'À venir'
        : item.state === 'ACTIVE'
          ? 'En cours'
          : 'Terminé',
    reward:
      [
        item.bonusUnits !== '0' ? `Bonus prévu : ${item.bonusUnits} unités` : null,
        item.rewardVersionId ? `Reward prévu : ${item.rewardVersionId}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Aucun bonus configuré',
    warning: item.disqualifiedAt
      ? `Disqualifié après correction le ${formatCustomerDate(item.disqualifiedAt, locale)}${
          item.rewardRevoked ? ' · droit Reward révoqué avant remise' : ''
        }`
      : item.rewardRevoked
        ? 'Droit Reward révoqué avant remise'
        : null,
  }));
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
};

export function customerStreakViewModels(
  view: CustomerStreaks,
  locale: CustomerLocale,
): CustomerStreakViewModel[] {
  return view.items.map((item) => ({
    id: item.id,
    title: item.name,
    period: `${item.period === 'DAILY' ? 'Quotidien' : 'Hebdomadaire, semaine dès lundi'} · ${item.timezone}`,
    current: `${item.currentPeriodStartLocal} · ${item.currentPeriodSuccess ? 'succès validé' : 'pas encore de succès'}`,
    series: `${item.consecutiveSuccesses} succès consécutif(s) · record ${item.longestStreak}${
      item.seriesStartedOn ? ` · série commencée le ${item.seriesStartedOn}` : ''
    }${item.lastBreakPeriodStartLocal ? ` · dernière rupture ${item.lastBreakPeriodStartLocal}` : ''}`,
    deadline: `Prochaine échéance locale : ${formatCustomerDate(item.currentPeriodEndsAt, locale)}`,
    history: item.history.map(
      (period) =>
        `${period.periodStartLocal} · ${period.success ? 'succès' : 'rupture'} · série ${period.consecutiveSuccesses}`,
    ),
    reviews: item.lateReviews.map(
      (review) =>
        `Revue PENDING pour ${review.periodStartLocal}, reçue le ${formatCustomerDate(review.receivedAt, locale)}`,
    ),
  }));
}

export function historicalStreakReviews(view: CustomerStreaks, locale: CustomerLocale): string[] {
  return view.historicalLateReviews.map(
    (review) =>
      `Revue historique PENDING pour ${review.periodStartLocal}, reçue le ${formatCustomerDate(review.receivedAt, locale)}`,
  );
}
