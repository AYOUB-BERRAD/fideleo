import type { LoyaltyUnit } from '../loyalty/ledger';

export const rewardStatuses = ['ACTIVE', 'ARCHIVED'] as const;
export type RewardStatus = (typeof rewardStatuses)[number];

export const rewardVersionStatuses = ['DRAFT', 'PUBLISHED', 'RETIRED'] as const;
export type RewardVersionStatus = (typeof rewardVersionStatuses)[number];

export const rewardStockModes = ['BOUNDED', 'UNLIMITED'] as const;
export type RewardStockMode = (typeof rewardStockModes)[number];

export type RewardConditions = { kind: 'ALWAYS' } | { kind: 'TERMS'; summary: string };

export interface Reward {
  id: string;
  tenantId: string;
  programId: string;
  name: string;
  status: RewardStatus;
  revision: bigint;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

export interface RewardVersion {
  id: string;
  tenantId: string;
  rewardId: string;
  version: number;
  unit: LoyaltyUnit;
  status: RewardVersionStatus;
  description: string;
  costUnits: bigint;
  conditions: RewardConditions;
  revision: bigint;
  validFrom: Date;
  validTo: Date | null;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  retiredAt: Date | null;
}

export interface RewardStoreStock {
  id: string;
  tenantId: string;
  rewardId: string;
  storeId: string;
  mode: RewardStockMode;
  remainingQuantity: bigint | null;
  reservedQuantity: bigint;
  revision: bigint;
  createdAt: Date;
  updatedAt: Date;
}

export interface RewardSnapshot {
  reward: Reward;
  versions: readonly RewardVersion[];
  stocks: readonly RewardStoreStock[];
}

export interface CustomerRewardStock {
  storeId: string;
  storeName: string;
  mode: RewardStockMode;
  remainingQuantity: bigint | null;
  reservedQuantity: bigint;
  availableQuantity: bigint | null;
  exhausted: boolean;
}

export interface CustomerRewardCatalogItem {
  rewardId: string;
  rewardVersionId: string;
  name: string;
  description: string;
  version: number;
  unit: LoyaltyUnit;
  costUnits: bigint;
  conditions: RewardConditions;
  insufficientUnits: boolean;
  stores: readonly CustomerRewardStock[];
}

export interface RewardPage<T> {
  items: readonly T[];
  nextCursor: string | null;
}

export type RewardErrorCode =
  | 'ONBOARDING_PUBLICATION_IN_PROGRESS'
  | 'REWARD_ARCHIVED'
  | 'REWARD_CONDITIONS_INVALID'
  | 'REWARD_COST_INVALID'
  | 'REWARD_INVALID'
  | 'REWARD_NOT_FOUND'
  | 'REWARD_PROGRAM_UNIT_MISMATCH'
  | 'REWARD_STOCK_BELOW_RESERVED'
  | 'REWARD_STOCK_INVALID'
  | 'REWARD_STOCK_NOT_FOUND'
  | 'REWARD_STOCK_VERSION_CONFLICT'
  | 'REWARD_VERSION_NOT_DRAFT'
  | 'REWARD_VERSION_NOT_FOUND'
  | 'REWARD_VERSION_PRECONDITION_FAILED'
  | 'REWARD_VERSION_PROTECTED';

export class RewardError extends Error {
  constructor(
    readonly code: RewardErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RewardError';
  }
}

const postgresBigintMaximum = 9_223_372_036_854_775_807n;

function invalid(code: RewardErrorCode, message: string): never {
  throw new RewardError(code, message);
}

function validDate(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) return invalid('REWARD_INVALID', `${field} is invalid.`);
  return new Date(value);
}

function boundedText(value: string, field: string, maximum: number): string {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maximum || /\p{Cc}/u.test(normalized)) {
    return invalid('REWARD_INVALID', `${field} is invalid.`);
  }
  return normalized;
}

export function validateRewardCost(value: bigint): bigint {
  if (value < 0n || value > postgresBigintMaximum) {
    return invalid('REWARD_COST_INVALID', 'Reward cost must be a non-negative PostgreSQL bigint.');
  }
  return value;
}

export function validateRewardConditions(value: RewardConditions): RewardConditions {
  if (!value || typeof value !== 'object' || !('kind' in value)) {
    return invalid('REWARD_CONDITIONS_INVALID', 'Reward conditions are invalid.');
  }
  if (value.kind === 'ALWAYS') {
    if (Object.keys(value).some((key) => key !== 'kind')) {
      return invalid('REWARD_CONDITIONS_INVALID', 'ALWAYS conditions have unknown fields.');
    }
    return { kind: 'ALWAYS' };
  }
  if (value.kind === 'TERMS') {
    if (Object.keys(value).some((key) => key !== 'kind' && key !== 'summary')) {
      return invalid('REWARD_CONDITIONS_INVALID', 'TERMS conditions have unknown fields.');
    }
    const summary = value.summary.trim();
    if (summary.length < 1 || summary.length > 500 || /\p{Cc}/u.test(summary)) {
      return invalid('REWARD_CONDITIONS_INVALID', 'TERMS summary is invalid.');
    }
    return { kind: 'TERMS', summary };
  }
  return invalid('REWARD_CONDITIONS_INVALID', 'Reward condition kind is invalid.');
}

export function createReward(input: {
  id: string;
  tenantId: string;
  programId: string;
  name: string;
  now: Date;
}): Reward {
  const now = validDate(input.now, 'Reward timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    programId: input.programId,
    name: boundedText(input.name, 'Reward name', 120),
    status: 'ACTIVE',
    revision: 1n,
    createdAt: now,
    updatedAt: new Date(now),
    archivedAt: null,
  };
}

export function createRewardVersion(input: {
  id: string;
  tenantId: string;
  rewardId: string;
  version: number;
  unit: LoyaltyUnit;
  description: string;
  costUnits: bigint;
  conditions: RewardConditions;
  now: Date;
}): RewardVersion {
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    return invalid('REWARD_INVALID', 'Reward version number is invalid.');
  }
  if (input.unit !== 'POINTS' && input.unit !== 'VISITS') {
    return invalid('REWARD_INVALID', 'Reward unit is invalid.');
  }
  const now = validDate(input.now, 'Reward version timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    rewardId: input.rewardId,
    version: input.version,
    unit: input.unit,
    status: 'DRAFT',
    description: boundedText(input.description, 'Reward description', 1_000),
    costUnits: validateRewardCost(input.costUnits),
    conditions: validateRewardConditions(input.conditions),
    revision: 1n,
    validFrom: now,
    validTo: null,
    createdAt: now,
    updatedAt: new Date(now),
    publishedAt: null,
    retiredAt: null,
  };
}

export function updateRewardVersionDraft(
  current: RewardVersion,
  input: {
    description?: string;
    costUnits?: bigint;
    conditions?: RewardConditions;
    now: Date;
  },
): RewardVersion {
  if (current.status !== 'DRAFT') {
    return invalid('REWARD_VERSION_NOT_DRAFT', 'Only a DRAFT reward version can be modified.');
  }
  const now = validDate(input.now, 'Reward version timestamp');
  if (now < current.createdAt) {
    return invalid('REWARD_INVALID', 'Reward version timestamp precedes creation.');
  }
  return {
    ...current,
    description:
      input.description === undefined
        ? current.description
        : boundedText(input.description, 'Reward description', 1_000),
    costUnits:
      input.costUnits === undefined ? current.costUnits : validateRewardCost(input.costUnits),
    conditions:
      input.conditions === undefined
        ? current.conditions
        : validateRewardConditions(input.conditions),
    revision: current.revision + 1n,
    updatedAt: now,
  };
}

export function createRewardStock(input: {
  id: string;
  tenantId: string;
  rewardId: string;
  storeId: string;
  mode: RewardStockMode;
  remainingQuantity: bigint | null;
  reservedQuantity?: bigint;
  now: Date;
}): RewardStoreStock {
  const reservedQuantity = input.reservedQuantity ?? 0n;
  if (reservedQuantity < 0n || reservedQuantity > postgresBigintMaximum) {
    return invalid('REWARD_STOCK_INVALID', 'Reserved reward stock is invalid.');
  }
  if (!rewardStockModes.includes(input.mode)) {
    return invalid('REWARD_STOCK_INVALID', 'Reward stock mode is invalid.');
  }
  if (
    (input.mode === 'UNLIMITED' && input.remainingQuantity !== null) ||
    (input.mode === 'BOUNDED' &&
      (input.remainingQuantity === null ||
        input.remainingQuantity < 0n ||
        input.remainingQuantity > postgresBigintMaximum))
  ) {
    return invalid('REWARD_STOCK_INVALID', 'Reward stock quantity does not match its mode.');
  }
  if (input.remainingQuantity !== null && input.remainingQuantity < reservedQuantity) {
    return invalid(
      'REWARD_STOCK_BELOW_RESERVED',
      'Remaining reward stock cannot be lower than reserved stock.',
    );
  }
  const now = validDate(input.now, 'Reward stock timestamp');
  return {
    id: input.id,
    tenantId: input.tenantId,
    rewardId: input.rewardId,
    storeId: input.storeId,
    mode: input.mode,
    remainingQuantity: input.remainingQuantity,
    reservedQuantity,
    revision: 1n,
    createdAt: now,
    updatedAt: new Date(now),
  };
}

export function rewardStockAvailable(stock: RewardStoreStock): bigint | null {
  return stock.remainingQuantity === null ? null : stock.remainingQuantity - stock.reservedQuantity;
}

export interface RewardCursor {
  createdAt: Date;
  id: string;
}

export interface RewardCatalogOptions {
  programs: Array<{ id: string; name: string; unit: LoyaltyUnit }>;
  stores: Array<{ id: string; name: string }>;
}

export interface CreateRewardCommand {
  tenantId: string;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
  programId: string;
  programVersionId?: string;
  name: string;
  unit: LoyaltyUnit;
  description: string;
  costUnits: bigint;
  conditions: RewardConditions;
}

export interface CreateOnboardingRewardCommand extends CreateRewardCommand {
  rewardId: string;
  rewardVersionId: string;
}

export interface CreateRewardDraftCommand {
  tenantId: string;
  rewardId: string;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
  unit: LoyaltyUnit;
  description: string;
  costUnits: bigint;
  conditions: RewardConditions;
}

export interface UpdateRewardDraftCommand {
  tenantId: string;
  rewardId: string;
  versionId: string;
  expectedRevision: bigint;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
  description?: string;
  costUnits?: bigint;
  conditions?: RewardConditions;
}

export interface PublishRewardDraftCommand {
  tenantId: string;
  rewardId: string;
  versionId: string;
  expectedPublishedVersion: number;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
}

export interface UpdateRewardStockCommand {
  tenantId: string;
  rewardId: string;
  storeId: string;
  expectedRevision: bigint;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
  mode: RewardStockMode;
  remainingQuantity: bigint | null;
  reason: string | null;
}

export interface ArchiveRewardCommand {
  tenantId: string;
  rewardId: string;
  expectedRevision: bigint;
  idempotencyKey: string;
  actorRef: string;
  requestId: string;
}

export interface RewardCatalogGateway {
  create(command: CreateRewardCommand): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  createOnboarding(
    command: CreateOnboardingRewardCommand,
  ): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  createDraft(
    command: CreateRewardDraftCommand,
  ): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  updateDraft(
    command: UpdateRewardDraftCommand,
  ): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  publish(
    command: PublishRewardDraftCommand,
  ): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  updateStock(
    command: UpdateRewardStockCommand,
  ): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  archive(command: ArchiveRewardCommand): Promise<{ replayed: boolean; result: RewardSnapshot }>;
  getBusiness(tenantId: string, rewardId: string): Promise<RewardSnapshot | null>;
  listBusiness(
    tenantId: string,
    page: { limit: number; cursor: RewardCursor | null },
  ): Promise<RewardPage<RewardSnapshot>>;
  listOptions(tenantId: string): Promise<RewardCatalogOptions>;
  listCustomer(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: RewardCursor | null; now: Date },
  ): Promise<RewardPage<CustomerRewardCatalogItem>>;
}
