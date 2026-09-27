import { selectTier, type TierDefinition } from './tier';
import type { ChallengeDefinition, ChallengeState } from './challenge';
import type { StreakRuleDefinition } from './streak';

const MAX_BIGINT = 9_223_372_036_854_775_807n;

export class EngagementSimulationError extends Error {
  constructor(
    readonly code: 'ENGAGEMENT_SIMULATION_INVALID' | 'ENGAGEMENT_SIMULATION_NOT_DRAFT',
    message: string,
  ) {
    super(message);
    this.name = 'EngagementSimulationError';
  }
}

export interface TierSimulation {
  qualifyingUnits: bigint;
  current: TierDefinition | null;
  next: TierDefinition | null;
  unitsToNext: bigint | null;
  assumptions: readonly string[];
  explanations: readonly string[];
}

export interface ChallengeSimulationHypothesis {
  occurredAt: Date;
  activityCount: bigint;
  earnedUnits: bigint;
}

export interface ChallengeSimulation {
  challengeDefinitionId: string;
  state: ChallengeState;
  metric: ChallengeDefinition['metric'];
  hypotheticalQuantity: bigint;
  progress: bigint;
  completed: boolean;
  wouldGrantBonus: boolean;
  assumptions: readonly string[];
  explanations: readonly string[];
}

export interface StreakSimulationPeriod {
  periodStartLocal: string;
  success: boolean;
}

export interface StreakSimulation {
  streakRuleId: string;
  period: StreakRuleDefinition['period'];
  consecutiveSuccesses: number;
  longestStreak: number;
  targetReached: boolean;
  targetReachedOn: string | null;
  lastBreakPeriodStartLocal: string | null;
  wouldGrantBonus: boolean;
  assumptions: readonly string[];
  explanations: readonly string[];
}

function validateQuantity(value: bigint, label: string): void {
  if (value < 0n || value > MAX_BIGINT) {
    throw new EngagementSimulationError(
      'ENGAGEMENT_SIMULATION_INVALID',
      `${label} must be a non-negative PostgreSQL bigint.`,
    );
  }
}

export function simulateTier(
  definitions: readonly TierDefinition[],
  qualifyingUnits: bigint,
): TierSimulation {
  validateQuantity(qualifyingUnits, 'qualifyingUnits');
  const ordered = [...definitions].sort((left, right) => left.rank - right.rank);
  const current = selectTier(ordered, qualifyingUnits);
  const next = ordered.find((definition) => definition.threshold > qualifyingUnits) ?? null;
  return {
    qualifyingUnits,
    current,
    next,
    unitsToNext: next ? next.threshold - qualifyingUnits : null,
    assumptions: [
      'Qualifying units are hypothetical and use the existing rolling 365-day tier window.',
      'No Activity, TierAssignment, RewardGrant, audit event, or outbox event is created.',
    ],
    explanations: [
      current
        ? `${current.name} is the highest configured tier whose threshold is met.`
        : 'No configured tier threshold is met.',
      next
        ? `${next.threshold - qualifyingUnits} additional qualifying units reach ${next.name}.`
        : 'There is no higher configured tier.',
    ],
  };
}

export function simulateChallenge(
  definition: ChallengeDefinition,
  hypothesis: ChallengeSimulationHypothesis,
): ChallengeSimulation {
  if (Number.isNaN(hypothesis.occurredAt.getTime())) {
    throw new EngagementSimulationError(
      'ENGAGEMENT_SIMULATION_INVALID',
      'Challenge occurredAt must be a valid instant.',
    );
  }
  validateQuantity(hypothesis.activityCount, 'activityCount');
  validateQuantity(hypothesis.earnedUnits, 'earnedUnits');
  const state: ChallengeState =
    hypothesis.occurredAt < definition.startsAt
      ? 'UPCOMING'
      : hypothesis.occurredAt >= definition.endsAt
        ? 'ENDED'
        : 'ACTIVE';
  const hypotheticalQuantity =
    definition.metric === 'ACTIVITY_COUNT' ? hypothesis.activityCount : hypothesis.earnedUnits;
  const progress = state === 'ACTIVE' ? hypotheticalQuantity : 0n;
  const completed = state === 'ACTIVE' && progress >= definition.target;
  return {
    challengeDefinitionId: definition.id,
    state,
    metric: definition.metric,
    hypotheticalQuantity,
    progress,
    completed,
    wouldGrantBonus:
      completed && (definition.bonusUnits > 0n || definition.rewardVersionId !== null),
    assumptions: [
      'occurredAt determines whether the hypothetical activity is inside the half-open challenge period [startsAt, endsAt).',
      `Progress uses ${definition.metric === 'ACTIVITY_COUNT' ? 'the hypothetical activity count' : 'the hypothetical earned units'}.`,
      'The result explains eligibility only; it does not promise that a future Activity will be accepted.',
    ],
    explanations: [
      state === 'ACTIVE'
        ? `The hypothetical activity is in-period and produces progress ${progress} of ${definition.target}.`
        : state === 'UPCOMING'
          ? 'The hypothetical activity is before the challenge period and contributes no progress.'
          : 'The hypothetical activity is at or after the challenge end and contributes no progress.',
      completed
        ? 'The target is met in the simulation; no ledger credit or RewardGrant is created.'
        : 'The target is not met in the simulation.',
      'This dry-run creates no ledger credit, RewardGrant, challenge progress, audit event, or outbox event.',
    ],
  };
}

function parseLocalDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new EngagementSimulationError(
      'ENGAGEMENT_SIMULATION_INVALID',
      'Streak periods must use ISO local dates.',
    );
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new EngagementSimulationError(
      'ENGAGEMENT_SIMULATION_INVALID',
      'Streak periods must use real calendar dates.',
    );
  }
  return parsed;
}

function localDateDistance(left: Date, right: Date): number {
  return Math.round((right.getTime() - left.getTime()) / (24 * 60 * 60 * 1000));
}

function addLocalDays(value: Date, days: number): string {
  const result = new Date(value);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

export function simulateStreak(
  rule: StreakRuleDefinition,
  periods: readonly StreakSimulationPeriod[],
): StreakSimulation {
  if (periods.length > 366) {
    throw new EngagementSimulationError(
      'ENGAGEMENT_SIMULATION_INVALID',
      'At most 366 hypothetical streak periods are allowed.',
    );
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: rule.timezone }).format(new Date(0));
  } catch {
    throw new EngagementSimulationError(
      'ENGAGEMENT_SIMULATION_INVALID',
      'The streak timezone must be a valid IANA timezone.',
    );
  }
  const parsed = periods.map((period) => ({
    ...period,
    date: parseLocalDate(period.periodStartLocal),
  }));
  const expectedDistance = rule.period === 'DAILY' ? 1 : 7;
  let consecutive = 0;
  let longest = 0;
  let targetReachedOn: string | null = null;
  let lastBreakPeriodStartLocal: string | null = null;
  for (let index = 0; index < parsed.length; index += 1) {
    const current = parsed[index]!;
    if (rule.period === 'WEEKLY' && current.date.getUTCDay() !== 1) {
      throw new EngagementSimulationError(
        'ENGAGEMENT_SIMULATION_INVALID',
        'WEEKLY streak periods must start on Monday.',
      );
    }
    const previous = parsed[index - 1];
    if (previous) {
      const distance = localDateDistance(previous.date, current.date);
      if (distance <= 0) {
        throw new EngagementSimulationError(
          'ENGAGEMENT_SIMULATION_INVALID',
          'Streak periods must be unique and strictly chronological.',
        );
      }
      if (distance !== expectedDistance) {
        consecutive = 0;
        lastBreakPeriodStartLocal = addLocalDays(previous.date, expectedDistance);
      }
    }
    if (current.success) {
      consecutive += 1;
      longest = Math.max(longest, consecutive);
      if (targetReachedOn === null && consecutive >= rule.targetPeriods) {
        targetReachedOn = current.periodStartLocal;
      }
    } else {
      consecutive = 0;
      lastBreakPeriodStartLocal = current.periodStartLocal;
    }
  }
  const targetReached = targetReachedOn !== null;
  return {
    streakRuleId: rule.id,
    period: rule.period,
    consecutiveSuccesses: consecutive,
    longestStreak: longest,
    targetReached,
    targetReachedOn,
    lastBreakPeriodStartLocal,
    wouldGrantBonus: targetReached && rule.bonusUnits > 0n,
    assumptions: [
      `${rule.period} periods are interpreted as local calendar periods in ${rule.timezone}.`,
      rule.period === 'WEEKLY'
        ? 'Weekly periods start on Monday.'
        : 'Daily periods advance by one local calendar date; DST does not add or remove a period.',
      'Each input period has at most one success. Missing or unsuccessful periods break the sequence.',
      'The 48-hour received_at late-review rule is not bypassed by this dry-run.',
    ],
    explanations: [
      targetReached
        ? `The ${rule.targetPeriods}-period target is first reached on ${targetReachedOn}.`
        : `The ${rule.targetPeriods}-period target is not reached.`,
      'No StreakPeriod, contribution, ledger bonus, audit event, or outbox event is created.',
    ],
  };
}
