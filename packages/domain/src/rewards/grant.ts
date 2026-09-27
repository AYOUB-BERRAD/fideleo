import type { LoyaltyUnit } from '../loyalty/ledger';
import type { RewardConditions } from './reward';

export const rewardGrantStatuses = ['ACTIVE'] as const;
export type RewardGrantStatus = (typeof rewardGrantStatuses)[number];

export const rewardGrantValidities = ['NOT_YET_VALID', 'VALID', 'EXPIRED'] as const;
export type RewardGrantValidity = (typeof rewardGrantValidities)[number];

export interface RewardGrant {
  id: string;
  tenantId: string;
  membershipId: string;
  rewardVersionId: string;
  sourceType: string;
  sourceRef: string;
  grantedAt: Date;
  expiresAt: Date | null;
  status: RewardGrantStatus;
  createdAt: Date;
}

export interface CustomerRewardGrant {
  grant: Omit<RewardGrant, 'sourceType' | 'sourceRef'>;
  rewardId: string;
  rewardName: string;
  rewardVersion: number;
  description: string;
  unit: LoyaltyUnit;
  costUnits: bigint;
  conditions: RewardConditions;
  validity: RewardGrantValidity;
  revoked: boolean;
  consumed: boolean;
}

export interface RewardGrantCursor {
  grantedAt: Date;
  id: string;
}

export interface RewardGrantPage {
  items: readonly CustomerRewardGrant[];
  nextCursor: string | null;
}

export type RewardGrantErrorCode =
  | 'REWARD_GRANT_INVALID'
  | 'REWARD_GRANT_MEMBERSHIP_NOT_ELIGIBLE'
  | 'REWARD_GRANT_NOT_FOUND'
  | 'REWARD_GRANT_NOT_USABLE'
  | 'REWARD_GRANT_SOURCE_CONFLICT'
  | 'REWARD_GRANT_VERSION_NOT_AVAILABLE';

export class RewardGrantError extends Error {
  constructor(
    readonly code: RewardGrantErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RewardGrantError';
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function invalid(message: string): never {
  throw new RewardGrantError('REWARD_GRANT_INVALID', message);
}

function uuid(value: string, field: string): string {
  if (!uuidPattern.test(value)) invalid(`${field} must be a UUID.`);
  return value;
}

function timestamp(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) invalid(`${field} is invalid.`);
  return new Date(value);
}

function source(value: string, field: string, maximum: number): string {
  if (
    value.length < 1 ||
    value.length > maximum ||
    value.trim() !== value ||
    /\p{Cc}/u.test(value)
  ) {
    invalid(`${field} is invalid.`);
  }
  return value;
}

export function createRewardGrant(input: {
  id: string;
  tenantId: string;
  membershipId: string;
  rewardVersionId: string;
  sourceType: string;
  sourceRef: string;
  grantedAt: Date;
  expiresAt: Date | null;
  createdAt: Date;
}): RewardGrant {
  const grantedAt = timestamp(input.grantedAt, 'Reward grant start');
  const createdAt = timestamp(input.createdAt, 'Reward grant creation');
  const expiresAt = input.expiresAt ? timestamp(input.expiresAt, 'Reward grant expiry') : null;
  if (expiresAt !== null && expiresAt <= grantedAt) {
    invalid('Reward grant expiry must be after its start.');
  }
  return {
    id: uuid(input.id, 'Reward grant identifier'),
    tenantId: uuid(input.tenantId, 'Reward grant tenant identifier'),
    membershipId: uuid(input.membershipId, 'Reward grant Membership identifier'),
    rewardVersionId: uuid(input.rewardVersionId, 'Reward grant version identifier'),
    sourceType: source(input.sourceType, 'Reward grant source type', 100),
    sourceRef: source(input.sourceRef, 'Reward grant source reference', 200),
    grantedAt,
    expiresAt,
    status: 'ACTIVE',
    createdAt,
  };
}

export function rewardGrantValidity(grant: RewardGrant, now: Date): RewardGrantValidity {
  const checkedAt = timestamp(now, 'Reward grant validation timestamp');
  if (checkedAt < grant.grantedAt) return 'NOT_YET_VALID';
  if (grant.expiresAt !== null && checkedAt >= grant.expiresAt) return 'EXPIRED';
  return 'VALID';
}

/** Pure guard for FID-36. It validates a grant but never reserves units or stock. */
export function assertRewardGrantUsable(
  grant: RewardGrant,
  expected: { tenantId: string; membershipId: string; now: Date },
): void {
  if (
    grant.tenantId !== expected.tenantId ||
    grant.membershipId !== expected.membershipId ||
    grant.status !== 'ACTIVE' ||
    rewardGrantValidity(grant, expected.now) !== 'VALID'
  ) {
    throw new RewardGrantError(
      'REWARD_GRANT_NOT_USABLE',
      'Reward grant is not usable in the requested scope and instant.',
    );
  }
}

export interface GrantRewardCommand {
  tenantId: string;
  membershipId: string;
  rewardVersionId: string;
  sourceType: string;
  sourceRef: string;
  grantedAt: Date;
  expiresAt: Date | null;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
}

export interface RewardGrantGateway {
  grant(command: GrantRewardCommand): Promise<{ replayed: boolean; result: RewardGrant }>;
  listCustomer(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: RewardGrantCursor | null; now: Date },
  ): Promise<RewardGrantPage>;
}
