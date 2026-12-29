import { deriveLoyaltyPosition, validateLoyaltyUnit, type LoyaltyUnit } from './ledger';

export const activityReversalKinds = ['RETURN', 'CORRECTION'] as const;
export type ActivityReversalKind = (typeof activityReversalKinds)[number];

export interface ActivityReversal {
  id: string;
  tenantId: string;
  activityId: string;
  accountId: string;
  ledgerEntryId: string;
  kind: ActivityReversalKind;
  sourceRef: string;
  quantity: bigint;
  reason: string;
  actorRef: string;
  occurredAt: Date;
  recordedAt: Date;
}

export interface RecordLoyaltyAdjustmentCommand {
  tenantId: string;
  idempotencyKey: string;
  requestId: string;
  actorRef: string;
  activityId: string;
  kind: ActivityReversalKind;
  sourceRef: string;
  quantity: bigint;
  reason: string;
}

export interface LoyaltyAdjustmentResult {
  adjustmentId: string;
  activityId: string;
  kind: ActivityReversalKind;
  unit: LoyaltyUnit;
  quantity: string;
  ledgerEntryId: string;
  balance: string;
  available: string;
  debt: string;
}

/** Gain accepté d'une adhésion, avec ce qui peut encore en être annulé (FID-104). */
export interface CorrectableActivity {
  activityId: string;
  kind: 'VISIT' | 'PURCHASE';
  source: 'STAFF' | 'POS';
  storeId: string;
  storeName: string;
  occurredAt: Date;
  unit: LoyaltyUnit;
  earnedQuantity: string;
  remainingQuantity: string;
}

export interface LoyaltyAdjustmentCommandGateway {
  /** `storeIds` nul : tous les magasins. `null` en retour : adhésion absente de ce commerce. */
  listCorrectableActivities(
    tenantId: string,
    membershipId: string,
    storeIds: readonly string[] | null,
  ): Promise<readonly CorrectableActivity[] | null>;
  findActivityStore(tenantId: string, activityId: string): Promise<string | null>;
  record(
    command: RecordLoyaltyAdjustmentCommand,
  ): Promise<{ replayed: boolean; result: LoyaltyAdjustmentResult }>;
}

export type LoyaltyAdjustmentErrorCode =
  | 'ADJUSTMENT_ACTIVITY_NOT_FOUND'
  | 'ADJUSTMENT_INVALID'
  | 'ADJUSTMENT_SOURCE_CONFLICT'
  | 'RETURN_QUANTITY_EXCEEDS_SOURCE';

export class LoyaltyAdjustmentError extends Error {
  constructor(
    readonly code: LoyaltyAdjustmentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LoyaltyAdjustmentError';
  }
}

function invalid(message: string): never {
  throw new LoyaltyAdjustmentError('ADJUSTMENT_INVALID', message);
}

function validatedText(value: string, field: string, maximum: number): string {
  if (
    value.length < 1 ||
    value.length > maximum ||
    value.trim() !== value ||
    /\p{Cc}/u.test(value)
  ) {
    return invalid(
      `${field} must contain 1 to ${maximum} non-control characters without outer whitespace.`,
    );
  }
  return value;
}

export function createActivityReversal(input: ActivityReversal): ActivityReversal {
  if (!activityReversalKinds.includes(input.kind)) return invalid('Adjustment kind is invalid.');
  if (input.quantity <= 0n || input.quantity > 9_223_372_036_854_775_807n) {
    return invalid('Adjustment quantity must be a positive PostgreSQL bigint.');
  }
  if (Number.isNaN(input.occurredAt.getTime()) || Number.isNaN(input.recordedAt.getTime())) {
    return invalid('Adjustment timestamp is invalid.');
  }
  if (input.recordedAt < input.occurredAt) {
    return invalid('Adjustment recording timestamp cannot precede occurrence.');
  }
  return {
    ...input,
    sourceRef: validatedText(input.sourceRef, 'Adjustment source reference', 200),
    reason: validatedText(input.reason, 'Adjustment reason', 500),
    actorRef: validatedText(input.actorRef, 'Adjustment actor reference', 200),
    occurredAt: new Date(input.occurredAt),
    recordedAt: new Date(input.recordedAt),
  };
}

export function reconstituteActivityReversal(reversal: ActivityReversal): ActivityReversal {
  return createActivityReversal(reversal);
}

export function createLoyaltyAdjustmentResult(input: {
  reversal: ActivityReversal;
  unit: LoyaltyUnit;
  balance: bigint;
}): LoyaltyAdjustmentResult {
  const position = deriveLoyaltyPosition(input.balance);
  return {
    adjustmentId: input.reversal.id,
    activityId: input.reversal.activityId,
    kind: input.reversal.kind,
    unit: validateLoyaltyUnit(input.unit),
    quantity: input.reversal.quantity.toString(),
    ledgerEntryId: input.reversal.ledgerEntryId,
    balance: position.balance.toString(),
    available: position.available.toString(),
    debt: position.debt.toString(),
  };
}
