import type { HeldLoyaltyPosition } from './ledger';

export const loyaltyHoldStatuses = ['ACTIVE', 'RELEASED', 'EXPIRED'] as const;
export type LoyaltyHoldStatus = (typeof loyaltyHoldStatuses)[number];

export interface PointLot {
  id: string;
  tenantId: string;
  accountId: string;
  creditEntryId: string;
  grantedQuantity: bigint;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface LedgerAllocation {
  id: string;
  tenantId: string;
  accountId: string;
  debitEntryId: string;
  pointLotId: string;
  quantity: bigint;
  createdAt: Date;
}

export interface LoyaltyHold {
  id: string;
  tenantId: string;
  accountId: string;
  sourceKey: string;
  quantity: bigint;
  status: LoyaltyHoldStatus;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  releasedAt: Date | null;
  expiredAt: Date | null;
}

export interface LoyaltyHoldAllocation {
  id: string;
  tenantId: string;
  accountId: string;
  holdId: string;
  pointLotId: string;
  quantity: bigint;
  createdAt: Date;
}

export type LoyaltyFifoErrorCode =
  | 'LOYALTY_FIFO_ACCOUNT_NOT_FOUND'
  | 'LOYALTY_FIFO_ALLOCATION_INCONSISTENT'
  | 'LOYALTY_FIFO_DEBT_OUTSTANDING'
  | 'LOYALTY_FIFO_EXPIRATION_CONFLICT'
  | 'LOYALTY_FIFO_HOLD_INVALID'
  | 'LOYALTY_FIFO_HOLD_NOT_ACTIVE'
  | 'LOYALTY_FIFO_HOLD_SOURCE_CONFLICT'
  | 'LOYALTY_FIFO_INSUFFICIENT_AVAILABLE'
  | 'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION';

export class LoyaltyFifoError extends Error {
  constructor(
    readonly code: LoyaltyFifoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LoyaltyFifoError';
  }
}

export interface CreateLoyaltyHoldInput {
  tenantId: string;
  accountId: string;
  sourceKey: string;
  quantity: bigint;
  expiresAt: Date;
}

export interface LoyaltyHoldGateway {
  create(input: CreateLoyaltyHoldInput): Promise<LoyaltyHold>;
  release(tenantId: string, holdId: string): Promise<LoyaltyHold>;
  position(tenantId: string, accountId: string, at?: Date): Promise<HeldLoyaltyPosition>;
}

export interface ExpirationBatchResult {
  claimedAccounts: number;
  expirationTranches: number;
}

export interface LoyaltyExpirationProcessor {
  processDue(now: Date, limit: number): Promise<ExpirationBatchResult>;
}

export interface LoyaltyReconciliationResult {
  balance: bigint;
  available: bigint;
  debt: bigint;
  createdLots: number;
  createdAllocations: number;
}

export interface LoyaltyReconciler {
  reconcile(
    tenantId: string,
    accountId: string,
    rebuiltAt: Date,
  ): Promise<LoyaltyReconciliationResult>;
}
