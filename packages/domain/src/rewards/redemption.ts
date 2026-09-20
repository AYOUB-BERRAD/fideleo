import type { LoyaltyUnit } from '../loyalty/ledger';
import type { RewardConditions } from './reward';

export const redemptionStatuses = ['RESERVED', 'CANCELLED', 'EXPIRED', 'FULFILLED'] as const;
export type RedemptionStatus = (typeof redemptionStatuses)[number];

export interface Redemption {
  id: string;
  tenantId: string;
  membershipId: string;
  accountId: string;
  rewardId: string;
  rewardVersionId: string;
  stockId: string;
  storeId: string;
  grantId: string | null;
  holdId: string | null;
  intentKey: string;
  unit: LoyaltyUnit;
  costUnits: bigint;
  status: RedemptionStatus;
  reservedAt: Date;
  expiresAt: Date;
  cancelledAt: Date | null;
  expiredAt: Date | null;
  fulfilledAt: Date | null;
  fulfillmentNonce: string | null;
  revision: bigint;
}

export interface CustomerRedemption extends Redemption {
  rewardName: string;
  rewardVersion: number;
  description: string;
  conditions: RewardConditions;
  storeName: string;
}

export interface RedemptionPage {
  items: readonly CustomerRedemption[];
  nextCursor: string | null;
}

export type RedemptionErrorCode =
  | 'REDEMPTION_DEBT_OUTSTANDING'
  | 'REDEMPTION_GRANT_CONFLICT'
  | 'REDEMPTION_GRANT_INVALID'
  | 'REDEMPTION_INSUFFICIENT_STOCK'
  | 'REDEMPTION_INSUFFICIENT_UNITS'
  | 'REDEMPTION_INTENT_CONFLICT'
  | 'REDEMPTION_INVALID'
  | 'REDEMPTION_NOT_FOUND'
  | 'REDEMPTION_NOT_RESERVED'
  | 'REDEMPTION_FULFILLMENT_NOT_FOUND'
  | 'REDEMPTION_FULFILLMENT_NOT_RESERVED'
  | 'REDEMPTION_VERSION_UNAVAILABLE';

export class RedemptionError extends Error {
  constructor(
    readonly code: RedemptionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RedemptionError';
  }
}

export interface ReserveRewardCommand {
  customerId: string;
  membershipId: string;
  rewardVersionId: string;
  storeId: string;
  grantId: string | null;
  intentKey: string;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
}

export interface CancelRedemptionCommand {
  customerId: string;
  membershipId: string;
  redemptionId: string;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
}

export interface FulfillRedemptionCommand {
  tenantId: string;
  storeId: string;
  staffMembershipId: string;
  nonce: string;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
}

export interface RedemptionGateway {
  reserve(
    command: ReserveRewardCommand,
  ): Promise<{ replayed: boolean; result: CustomerRedemption }>;
  cancel(
    command: CancelRedemptionCommand,
  ): Promise<{ replayed: boolean; result: CustomerRedemption }>;
  fulfill(
    command: FulfillRedemptionCommand,
  ): Promise<{ replayed: boolean; result: CustomerRedemption }>;
  getCustomer(
    customerId: string,
    membershipId: string,
    redemptionId: string,
  ): Promise<CustomerRedemption>;
  listCustomer(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: { reservedAt: Date; id: string } | null },
  ): Promise<RedemptionPage>;
}

export interface RedemptionExpirationProcessor {
  processDue(limit: number): Promise<{ claimed: number; expired: number }>;
}
