export type StreakPeriodicity = 'DAILY' | 'WEEKLY';

export interface StreakRuleDefinition {
  id: string;
  tenantId: string;
  programVersionId: string;
  name: string;
  period: StreakPeriodicity;
  timezone: string;
  targetPeriods: number;
  bonusUnits: bigint;
}

export interface StreakPeriodHistory {
  periodStartLocal: string;
  startsAt: Date;
  endsAt: Date;
  success: boolean;
  consecutiveSuccesses: number;
  seriesStartedOn: string | null;
  firstSucceededAt: Date | null;
  invalidatedAt: Date | null;
}

export interface StreakLateReview {
  id: string;
  activityId: string;
  periodStartLocal: string;
  periodEndsAt: Date;
  receivedAt: Date;
  status: 'PENDING';
}

export interface HistoricalStreakLateReview extends StreakLateReview {
  streakRuleId: string;
  programVersionId: string;
}

export interface MembershipStreak extends StreakRuleDefinition {
  currentPeriodStartLocal: string;
  currentPeriodStartsAt: Date;
  currentPeriodEndsAt: Date;
  currentPeriodSuccess: boolean;
  consecutiveSuccesses: number;
  longestStreak: number;
  seriesStartedOn: string | null;
  lastBreakPeriodStartLocal: string | null;
  pendingReviewCount: number;
  history: readonly StreakPeriodHistory[];
  lateReviews: readonly StreakLateReview[];
}

export interface MembershipStreakView {
  membershipId: string;
  programVersionId: string;
  items: readonly MembershipStreak[];
  historicalPendingReviewCount: number;
  historicalLateReviews: readonly HistoricalStreakLateReview[];
}

export interface StreakGateway {
  listDefinitions(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<readonly StreakRuleDefinition[]>;
  replaceDefinitions(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    rules: readonly StreakRuleDefinition[];
  }): Promise<readonly StreakRuleDefinition[]>;
  getBusiness(tenantId: string, membershipId: string, asOf: Date): Promise<MembershipStreakView>;
  getCustomer(customerId: string, membershipId: string, asOf: Date): Promise<MembershipStreakView>;
}

export class StreakError extends Error {
  constructor(
    readonly code:
      | 'STREAK_INVALID'
      | 'STREAK_VERSION_IMMUTABLE'
      | 'STREAK_MEMBERSHIP_NOT_FOUND'
      | 'STREAK_PROGRAM_UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.name = 'StreakError';
  }
}

export function validateStreakRuleDefinitions(definitions: readonly StreakRuleDefinition[]): void {
  if (definitions.length > 100) {
    throw new StreakError('STREAK_INVALID', 'At most 100 streak rules are allowed.');
  }
  for (const rule of definitions) {
    if (
      rule.name.trim() !== rule.name ||
      rule.name.length < 1 ||
      rule.name.length > 120 ||
      !['DAILY', 'WEEKLY'].includes(rule.period) ||
      rule.timezone.length < 1 ||
      rule.timezone.length > 100 ||
      !Number.isInteger(rule.targetPeriods) ||
      rule.targetPeriods < 1 ||
      rule.targetPeriods > 2_147_483_647 ||
      rule.bonusUnits < 0n ||
      rule.bonusUnits > 9_223_372_036_854_775_807n
    ) {
      throw new StreakError('STREAK_INVALID', 'Streak rule definition is invalid.');
    }
  }
}
