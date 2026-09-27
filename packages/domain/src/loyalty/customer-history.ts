import type { ActivityKind } from './activity';
import type { ActivityReversalKind } from './adjustment';
import type { LoyaltyEntryKind, LoyaltyUnit } from './ledger';
import type { MembershipTierView } from '../engagement/tier';

export type CustomerLoyaltyProgramStatus = 'ACTIVE' | 'RETIRED';

export type CustomerLoyaltyHistorySource =
  | {
      kind: 'ACTIVITY';
      activityId: string;
      activityKind: ActivityKind;
      activityOccurredAt: Date;
      originalQuantity: bigint;
      storeId: string;
      storeName: string;
    }
  | {
      kind: 'ADJUSTMENT';
      adjustmentId: string;
      adjustmentKind: ActivityReversalKind;
      activityId: string;
      activityKind: ActivityKind;
      activityOccurredAt: Date;
      originalQuantity: bigint;
      storeId: string;
      storeName: string;
    }
  | {
      kind: 'REWARD_FULFILLMENT';
      redemptionId: string;
      rewardName: string;
      storeId: string;
      storeName: string;
    }
  | { kind: 'EXPIRATION' }
  | { kind: 'OTHER' };

export interface CustomerLoyaltyHistoryEntry {
  ledgerEntryId: string;
  entryKind: LoyaltyEntryKind;
  quantity: bigint;
  occurredAt: Date;
  recordedAt: Date;
  source: CustomerLoyaltyHistorySource;
}

export interface CustomerLoyaltyHistoryPage {
  items: readonly CustomerLoyaltyHistoryEntry[];
  nextCursor: string | null;
}

export interface CustomerLoyaltyView {
  membershipId: string;
  membershipStatus: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  programName: string;
  programStatus: CustomerLoyaltyProgramStatus;
  unit: LoyaltyUnit;
  balance: bigint;
  available: bigint;
  debt: bigint;
  activeHolds: bigint;
  asOf: Date;
  tier: MembershipTierView;
  history: CustomerLoyaltyHistoryPage;
}

export interface CustomerLoyaltyHistoryRepository {
  get(
    customerId: string,
    membershipId: string,
    page: {
      limit: number;
      cursor: { occurredAt: Date; ledgerEntryId: string } | null;
    },
  ): Promise<Omit<CustomerLoyaltyView, 'tier'>>;
}

export type CustomerLoyaltyHistoryErrorCode =
  | 'CUSTOMER_LOYALTY_INVALID'
  | 'CUSTOMER_LOYALTY_NOT_FOUND'
  | 'CUSTOMER_LOYALTY_PROGRAM_UNAVAILABLE';

export class CustomerLoyaltyHistoryError extends Error {
  constructor(
    readonly code: CustomerLoyaltyHistoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CustomerLoyaltyHistoryError';
  }
}
