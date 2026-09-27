export type ChallengeMetric = 'ACTIVITY_COUNT' | 'EARNED_UNITS';
export type ChallengeState = 'UPCOMING' | 'ACTIVE' | 'ENDED';

export interface ChallengeDefinition {
  id: string;
  tenantId: string;
  programVersionId: string;
  name: string;
  metric: ChallengeMetric;
  target: bigint;
  startsAt: Date;
  endsAt: Date;
  bonusUnits: bigint;
  rewardVersionId: string | null;
  rewardExpiresAfterDays: number | null;
}

export interface MembershipChallenge extends ChallengeDefinition {
  state: ChallengeState;
  progress: bigint;
  completedAt: Date | null;
  disqualifiedAt: Date | null;
  rewardRevoked: boolean;
}

export interface MembershipChallengeView {
  membershipId: string;
  programVersionId: string;
  items: readonly MembershipChallenge[];
}

export interface ChallengeGateway {
  listDefinitions(
    tenantId: string,
    programId: string,
    versionId: string,
  ): Promise<readonly ChallengeDefinition[]>;
  replaceDefinitions(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    challenges: readonly ChallengeDefinition[];
  }): Promise<readonly ChallengeDefinition[]>;
  getBusiness(tenantId: string, membershipId: string, asOf: Date): Promise<MembershipChallengeView>;
  getCustomer(
    customerId: string,
    membershipId: string,
    asOf: Date,
  ): Promise<MembershipChallengeView>;
}

export class ChallengeError extends Error {
  constructor(
    readonly code:
      | 'CHALLENGE_INVALID'
      | 'CHALLENGE_VERSION_IMMUTABLE'
      | 'CHALLENGE_MEMBERSHIP_NOT_FOUND'
      | 'CHALLENGE_PROGRAM_UNAVAILABLE'
      | 'CHALLENGE_MEMBERSHIP_NOT_ELIGIBLE',
    message: string,
  ) {
    super(message);
    this.name = 'ChallengeError';
  }
}

export function validateChallengeDefinitions(definitions: readonly ChallengeDefinition[]): void {
  if (definitions.length > 100) {
    throw new ChallengeError('CHALLENGE_INVALID', 'At most 100 challenges are allowed.');
  }
  for (const challenge of definitions) {
    if (
      challenge.name.trim() !== challenge.name ||
      challenge.name.length < 1 ||
      challenge.name.length > 120 ||
      !['ACTIVITY_COUNT', 'EARNED_UNITS'].includes(challenge.metric) ||
      challenge.target <= 0n ||
      challenge.target > 9_223_372_036_854_775_807n ||
      challenge.bonusUnits < 0n ||
      challenge.bonusUnits > 9_223_372_036_854_775_807n ||
      Number.isNaN(challenge.startsAt.getTime()) ||
      Number.isNaN(challenge.endsAt.getTime()) ||
      challenge.startsAt >= challenge.endsAt ||
      (challenge.rewardVersionId === null && challenge.rewardExpiresAfterDays !== null) ||
      (challenge.rewardExpiresAfterDays !== null &&
        (!Number.isInteger(challenge.rewardExpiresAfterDays) ||
          challenge.rewardExpiresAfterDays < 1 ||
          challenge.rewardExpiresAfterDays > 36_500))
    ) {
      throw new ChallengeError('CHALLENGE_INVALID', 'Challenge definition is invalid.');
    }
  }
}
