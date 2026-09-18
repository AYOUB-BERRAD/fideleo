import { programModes, type ProgramMode } from './program';

export const loyaltyUnits = programModes;
export type LoyaltyUnit = ProgramMode;

export const loyaltyEntryKinds = ['CREDIT', 'DEBIT'] as const;
export type LoyaltyEntryKind = (typeof loyaltyEntryKinds)[number];

export interface LoyaltyAccount {
  id: string;
  tenantId: string;
  membershipId: string;
  programId: string;
  unit: LoyaltyUnit;
  balance: bigint;
  version: bigint;
  createdAt: Date;
  updatedAt: Date;
}

export interface LedgerEntry {
  id: string;
  tenantId: string;
  accountId: string;
  entryKind: LoyaltyEntryKind;
  quantity: bigint;
  sourceKey: string;
  occurredAt: Date;
  recordedAt: Date;
}

export interface LoyaltyPostingResult {
  entry: LedgerEntry;
  balance: bigint;
  accountVersion: bigint;
}

export type LoyaltyLedgerErrorCode =
  | 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT'
  | 'LOYALTY_DEBT_OUTSTANDING'
  | 'LOYALTY_ACCOUNT_NOT_FOUND'
  | 'LOYALTY_ENTRY_INVALID'
  | 'LOYALTY_INSUFFICIENT_AVAILABLE'
  | 'LOYALTY_INVALID'
  | 'LOYALTY_SOURCE_CONFLICT'
  | 'LOYALTY_UNIT_MISMATCH';

export class LoyaltyLedgerError extends Error {
  constructor(
    readonly code: LoyaltyLedgerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LoyaltyLedgerError';
  }
}

export interface LoyaltyPosition {
  balance: bigint;
  available: bigint;
  debt: bigint;
}

export interface HeldLoyaltyPosition extends LoyaltyPosition {
  activeHolds: bigint;
}

export function deriveLoyaltyPosition(balance: bigint): LoyaltyPosition;
export function deriveLoyaltyPosition(balance: bigint, activeHolds: bigint): HeldLoyaltyPosition;
export function deriveLoyaltyPosition(
  balance: bigint,
  activeHolds?: bigint,
): LoyaltyPosition | HeldLoyaltyPosition {
  if (activeHolds !== undefined && activeHolds < 0n) {
    throw new LoyaltyLedgerError('LOYALTY_INVALID', 'Active holds cannot be negative.');
  }
  const held = activeHolds ?? 0n;
  const position: LoyaltyPosition = {
    balance,
    available: balance > held ? balance - held : 0n,
    debt: balance < 0n ? -balance : 0n,
  };
  return activeHolds === undefined ? position : { ...position, activeHolds };
}

export function assertSpendable(balance: bigint, requestedQuantity: bigint): LoyaltyPosition;
export function assertSpendable(
  balance: bigint,
  activeHolds: bigint,
  requestedQuantity: bigint,
): HeldLoyaltyPosition;
export function assertSpendable(
  balance: bigint,
  activeHoldsOrRequestedQuantity: bigint,
  requestedQuantity?: bigint,
): LoyaltyPosition | HeldLoyaltyPosition {
  const activeHolds = requestedQuantity === undefined ? undefined : activeHoldsOrRequestedQuantity;
  const requested = requestedQuantity ?? activeHoldsOrRequestedQuantity;
  if (requested <= 0n) {
    throw new LoyaltyLedgerError(
      'LOYALTY_ENTRY_INVALID',
      'Spendable quantity must be strictly positive.',
    );
  }
  const position =
    activeHolds === undefined
      ? deriveLoyaltyPosition(balance)
      : deriveLoyaltyPosition(balance, activeHolds);
  if (position.debt > 0n) {
    throw new LoyaltyLedgerError(
      'LOYALTY_DEBT_OUTSTANDING',
      'Loyalty debt must be cleared before spending.',
    );
  }
  if (requested > position.available) {
    throw new LoyaltyLedgerError(
      'LOYALTY_INSUFFICIENT_AVAILABLE',
      'Requested quantity exceeds the available loyalty balance.',
    );
  }
  return position;
}

function invalid(message: string): never {
  throw new LoyaltyLedgerError('LOYALTY_INVALID', message);
}

function copyDate(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) return invalid(`${field} is invalid.`);
  return new Date(value);
}

export function validateLoyaltyUnit(unit: LoyaltyUnit): LoyaltyUnit {
  if (!loyaltyUnits.includes(unit)) return invalid('Loyalty unit must be POINTS or VISITS.');
  return unit;
}

export function validateSourceKey(value: string): string {
  if (value.length < 1 || value.length > 200 || value.trim() !== value || /\p{Cc}/u.test(value)) {
    throw new LoyaltyLedgerError(
      'LOYALTY_ENTRY_INVALID',
      'Ledger source key must contain 1 to 200 non-control characters without outer whitespace.',
    );
  }
  return value;
}

export function createLoyaltyAccount(input: {
  id: string;
  tenantId: string;
  membershipId: string;
  programId: string;
  unit: LoyaltyUnit;
  now: Date;
}): LoyaltyAccount {
  const now = copyDate(input.now, 'Loyalty account timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    membershipId: input.membershipId,
    programId: input.programId,
    unit: validateLoyaltyUnit(input.unit),
    balance: 0n,
    version: 0n,
    createdAt: now,
    updatedAt: new Date(now),
  };
}

export function reconstituteLoyaltyAccount(account: LoyaltyAccount): LoyaltyAccount {
  const base = createLoyaltyAccount({ ...account, now: account.createdAt });
  if (
    account.version < 0n ||
    Number.isNaN(account.updatedAt.getTime()) ||
    account.updatedAt < account.createdAt
  ) {
    return invalid('Stored loyalty account is invalid.');
  }
  return {
    ...base,
    balance: account.balance,
    version: account.version,
    updatedAt: new Date(account.updatedAt),
  };
}

export function createLedgerEntry(input: {
  id: string;
  tenantId: string;
  accountId: string;
  entryKind: LoyaltyEntryKind;
  quantity: bigint;
  sourceKey: string;
  occurredAt: Date;
  recordedAt: Date;
}): LedgerEntry {
  if (!loyaltyEntryKinds.includes(input.entryKind)) {
    throw new LoyaltyLedgerError('LOYALTY_ENTRY_INVALID', 'Ledger entry kind is invalid.');
  }
  if (
    input.quantity === 0n ||
    (input.entryKind === 'CREDIT' && input.quantity < 0n) ||
    (input.entryKind === 'DEBIT' && input.quantity > 0n)
  ) {
    throw new LoyaltyLedgerError(
      'LOYALTY_ENTRY_INVALID',
      'CREDIT quantity must be positive and DEBIT quantity must be negative.',
    );
  }
  const occurredAt = copyDate(input.occurredAt, 'Ledger occurrence timestamp');
  const recordedAt = copyDate(input.recordedAt, 'Ledger recording timestamp');
  if (recordedAt < occurredAt) {
    throw new LoyaltyLedgerError(
      'LOYALTY_ENTRY_INVALID',
      'Ledger recording timestamp cannot precede occurrence.',
    );
  }
  return {
    ...input,
    sourceKey: validateSourceKey(input.sourceKey),
    occurredAt,
    recordedAt,
  };
}

export function reconstituteLedgerEntry(entry: LedgerEntry): LedgerEntry {
  return createLedgerEntry(entry);
}

export interface EnsureLoyaltyAccountInput {
  candidate: LoyaltyAccount;
}

export interface LoyaltyLedgerTransaction {
  ensureAccount(input: EnsureLoyaltyAccountInput): Promise<LoyaltyAccount>;
  findAccount(accountId: string): Promise<LoyaltyAccount | null>;
  postEntry(entry: LedgerEntry): Promise<LoyaltyPostingResult>;
}

export interface LoyaltyLedgerRepository {
  transaction<T>(
    tenantId: string,
    operation: (transaction: LoyaltyLedgerTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface LoyaltyProjectionRebuilder {
  rebuild(tenantId: string, accountId: string, rebuiltAt: Date): Promise<LoyaltyAccount>;
}
