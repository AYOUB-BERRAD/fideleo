export interface TierRewardGrantBenefit {
  type: 'REWARD_GRANT';
  rewardVersionId: string;
  expiresAfterDays: number | null;
}

export interface TierDefinition {
  id: string;
  tenantId: string;
  programVersionId: string;
  rank: number;
  name: string;
  threshold: bigint;
  windowDays: 365;
  benefits: readonly TierRewardGrantBenefit[];
}

export interface QualifyingActivity {
  occurredAt: Date;
  earnedQuantity: bigint;
  reversals: readonly { occurredAt: Date; quantity: bigint }[];
}

export interface TierAssignment {
  id: string;
  tenantId: string;
  membershipId: string;
  programId: string;
  programVersionId: string;
  tierDefinitionId: string;
  tierName: string;
  startsAt: Date;
  endsAt: Date | null;
  qualifyingUnits: bigint;
}

export interface MembershipTierView {
  membershipId: string;
  programId: string;
  programVersionId: string;
  qualifyingUnits: bigint;
  windowDays: 365;
  current: TierDefinition | null;
  next: TierDefinition | null;
  unitsToNext: bigint | null;
  history: readonly TierAssignment[];
}

export interface TierGateway {
  listDefinitions(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<readonly TierDefinition[]>;
  replaceDefinitions(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    definitions: readonly TierDefinition[];
  }): Promise<readonly TierDefinition[]>;
  reevaluate(input: {
    tenantId: string;
    membershipId: string;
    asOf: Date;
    actorRef: string;
    requestId: string;
  }): Promise<{
    changed: boolean;
    programId: string;
    programVersionId: string;
    tierDefinitionId: string | null;
    qualifyingUnits: bigint;
  }>;
  getBusiness(tenantId: string, membershipId: string, asOf: Date): Promise<MembershipTierView>;
  getCustomer(customerId: string, membershipId: string, asOf: Date): Promise<MembershipTierView>;
}

export interface TierReevaluationBatchResult {
  claimed: number;
  changed: number;
}

export interface TierReevaluationProcessor {
  processDue(now: Date, limit: number): Promise<TierReevaluationBatchResult>;
}

/** The whole database statement rolled back; a later poll may safely try again. */
export class TierReevaluationConflictError extends Error {
  constructor() {
    super('Tier reevaluation conflicted with another transaction.');
    this.name = 'TierReevaluationConflictError';
  }
}

export class TierError extends Error {
  constructor(
    readonly code:
      | 'TIER_INVALID'
      | 'TIER_VERSION_IMMUTABLE'
      | 'TIER_MEMBERSHIP_NOT_FOUND'
      | 'TIER_PROGRAM_UNAVAILABLE'
      | 'TIER_REEVALUATION_OUT_OF_ORDER',
    message: string,
  ) {
    super(message);
    this.name = 'TierError';
  }
}

export function validateTierDefinitions(definitions: readonly TierDefinition[]): void {
  const ordered = [...definitions].sort((left, right) => left.rank - right.rank);
  let previousThreshold: bigint | null = null;
  const ranks = new Set<number>();
  for (const tier of ordered) {
    if (
      !Number.isInteger(tier.rank) ||
      tier.rank <= 0 ||
      tier.rank > 2_147_483_647 ||
      ranks.has(tier.rank)
    ) {
      throw new TierError('TIER_INVALID', 'Tier ranks must be unique positive integers.');
    }
    ranks.add(tier.rank);
    if (tier.name.trim() !== tier.name || tier.name.length < 1 || tier.name.length > 120) {
      throw new TierError('TIER_INVALID', 'Tier names must be non-empty and bounded.');
    }
    if (
      tier.threshold < 0n ||
      tier.threshold > 9_223_372_036_854_775_807n ||
      tier.windowDays !== 365
    ) {
      throw new TierError('TIER_INVALID', 'Tier threshold or window is invalid.');
    }
    if (previousThreshold !== null && tier.threshold <= previousThreshold) {
      throw new TierError('TIER_INVALID', 'Tier thresholds must strictly increase with rank.');
    }
    previousThreshold = tier.threshold;
  }
}

export function selectTier(
  definitions: readonly TierDefinition[],
  qualifyingUnits: bigint,
): TierDefinition | null {
  if (qualifyingUnits < 0n)
    throw new TierError('TIER_INVALID', 'Qualifying units cannot be negative.');
  validateTierDefinitions(definitions);
  return (
    [...definitions]
      .filter((tier) => tier.threshold <= qualifyingUnits)
      .sort((left, right) => right.rank - left.rank)[0] ?? null
  );
}

/** Inclusive 365-day elapsed-time window: [asOf - 365 days, asOf]. */
export function calculateQualifyingUnits(
  activities: readonly QualifyingActivity[],
  asOf: Date,
): bigint {
  if (Number.isNaN(asOf.getTime())) throw new TierError('TIER_INVALID', 'asOf is invalid.');
  const windowStart = new Date(asOf.getTime() - 365 * 24 * 60 * 60 * 1000);
  return activities.reduce((total, activity) => {
    if (activity.occurredAt < windowStart || activity.occurredAt > asOf) return total;
    const reversed = activity.reversals
      .filter((reversal) => reversal.occurredAt <= asOf)
      .reduce((sum, reversal) => sum + reversal.quantity, 0n);
    const net = activity.earnedQuantity - reversed;
    return total + (net > 0n ? net : 0n);
  }, 0n);
}
