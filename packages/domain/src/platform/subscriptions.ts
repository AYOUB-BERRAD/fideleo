/**
 * FID-83 (ADR-017) : offres, abonnements et règlements suivis à la main par le superadmin.
 *
 * Fideleo n'encaisse rien : un règlement est la trace d'un virement ou d'espèces reçus hors
 * Fideleo. Les montants sont en dirhams entiers.
 */

export const subscriptionPlanStatuses = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const;
export type SubscriptionPlanStatus = (typeof subscriptionPlanStatuses)[number];

export const billingPeriods = ['MONTHLY', 'SEMIANNUAL', 'ANNUAL'] as const;
export type BillingPeriod = (typeof billingPeriods)[number];

/** Statuts enregistrés. `PAST_DUE` n'est jamais enregistré : il se lit (période échue). */
export const storedSubscriptionStatuses = ['TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED'] as const;
export type StoredSubscriptionStatus = (typeof storedSubscriptionStatuses)[number];
export type SubscriptionStatus = StoredSubscriptionStatus | 'PAST_DUE';

export const subscriptionPaymentMethods = ['VIREMENT', 'ESPECES', 'AUTRE'] as const;
export type SubscriptionPaymentMethod = (typeof subscriptionPaymentMethods)[number];

export const PLAN_NAME_MAX_LENGTH = 40;
export const PLAN_FEATURE_MAX_LENGTH = 80;
export const PLAN_FEATURES_MAX = 8;
export const PLAN_PRICE_MAX_MAD = 1_000_000;
export const PAYMENT_AMOUNT_MAX_MAD = 10_000_000;
export const PAYMENT_REFERENCE_MAX_LENGTH = 80;

export type PlatformErrorCode =
  | 'PLATFORM_ACCESS_DENIED'
  | 'PLATFORM_INVALID'
  | 'PLATFORM_NOT_FOUND'
  | 'PLATFORM_VERSION_CONFLICT';

export class PlatformError extends Error {
  constructor(
    readonly code: PlatformErrorCode,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = 'PlatformError';
  }
}

export interface SubscriptionPlan {
  id: string;
  code: string;
  name: string;
  /** `null` = prix à fixer : l'offre ne peut pas être publiée. */
  monthlyPriceMad: number | null;
  maxCustomers: number | null;
  maxStores: number | null;
  features: readonly string[];
  status: SubscriptionPlanStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionSettings {
  trialDays: number | null;
  semiannualDiscountPercent: number | null;
  annualDiscountPercent: number | null;
  postTrialPlanId: string | null;
  version: number;
  updatedAt: Date;
}

export interface TenantSubscription {
  tenantId: string;
  planId: string;
  billingPeriod: BillingPeriod;
  /** Prix de la période, figé à la souscription. `null` tant que l'offre n'avait pas de prix. */
  priceMad: number | null;
  status: StoredSubscriptionStatus;
  trialEndsAt: Date | null;
  paidUntil: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionPayment {
  id: string;
  tenantId: string;
  amountMad: number;
  method: SubscriptionPaymentMethod;
  reference: string | null;
  receivedAt: Date;
  coveredUntil: Date;
  recordedBy: string;
  recordedAt: Date;
  cancelledAt: Date | null;
  cancelledBy: string | null;
}

export type PlatformAuditAction =
  | 'subscription_plan.created'
  | 'subscription_plan.updated'
  | 'subscription_settings.updated'
  | 'tenant_subscription.updated'
  | 'subscription_payment.recorded'
  | 'subscription_payment.cancelled';

export interface PlatformAuditEvent {
  id: string;
  actorRef: string;
  action: PlatformAuditAction;
  resourceType:
    | 'subscription_plan'
    | 'subscription_settings'
    | 'tenant_subscription'
    | 'subscription_payment';
  resourceId: string;
  tenantId: string | null;
  requestId: string;
  occurredAt: Date;
  details: Record<string, unknown>;
}

const controlCharacters = /\p{Cc}/u;

function invalid(field: string, message: string): PlatformError {
  return new PlatformError('PLATFORM_INVALID', message, field);
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw invalid(field, `${field} must be a string.`);
  const normalized = value.trim().replace(/\s+/gu, ' ');
  if (normalized.length < 1 || normalized.length > max || controlCharacters.test(normalized)) {
    throw invalid(field, `${field} must contain 1 to ${max} characters.`);
  }
  return normalized;
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(field, `${field} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function optionalInteger(value: unknown, field: string, min: number, max: number): number | null {
  return value === null || value === undefined ? null : integer(value, field, min, max);
}

function oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
    throw invalid(field, `${field} must be one of ${values.join(', ')}.`);
  }
  return value as T;
}

export function billingPeriodMonths(period: BillingPeriod): number {
  return period === 'MONTHLY' ? 1 : period === 'SEMIANNUAL' ? 6 : 12;
}

/** Ajoute des mois en UTC ; le 31 janvier + 1 mois donne le 28 (ou 29) février. */
export function addUtcMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export interface SubscriptionPlanInput {
  name: unknown;
  monthlyPriceMad: unknown;
  maxCustomers: unknown;
  maxStores: unknown;
  features: unknown;
  status: unknown;
}

function planFields(input: SubscriptionPlanInput) {
  if (!Array.isArray(input.features) || input.features.length > PLAN_FEATURES_MAX) {
    throw invalid('features', `features must hold at most ${PLAN_FEATURES_MAX} items.`);
  }
  const fields = {
    name: text(input.name, 'name', PLAN_NAME_MAX_LENGTH),
    monthlyPriceMad: optionalInteger(
      input.monthlyPriceMad,
      'monthlyPriceMad',
      0,
      PLAN_PRICE_MAX_MAD,
    ),
    maxCustomers: optionalInteger(input.maxCustomers, 'maxCustomers', 1, 10_000_000),
    maxStores: optionalInteger(input.maxStores, 'maxStores', 1, 10_000),
    features: input.features.map((feature, index) =>
      text(feature, `features[${index}]`, PLAN_FEATURE_MAX_LENGTH),
    ),
    status: oneOf(input.status, subscriptionPlanStatuses, 'status'),
  };
  if (fields.status === 'PUBLISHED' && fields.monthlyPriceMad === null) {
    throw invalid('monthlyPriceMad', 'A published plan needs a monthly price.');
  }
  return fields;
}

export function createSubscriptionPlan(
  input: SubscriptionPlanInput & { id: string; code: unknown; now: Date },
): SubscriptionPlan {
  const code = text(input.code, 'code', 32);
  if (!/^[a-z0-9][a-z0-9-]{1,31}$/u.test(code)) {
    throw invalid('code', 'code must use lowercase letters, digits and dashes.');
  }
  return {
    id: input.id,
    code,
    ...planFields(input),
    version: 1,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function updateSubscriptionPlan(
  plan: SubscriptionPlan,
  input: SubscriptionPlanInput,
  now: Date,
): SubscriptionPlan {
  return { ...plan, ...planFields(input), version: plan.version + 1, updatedAt: now };
}

export interface SubscriptionSettingsInput {
  trialDays: unknown;
  semiannualDiscountPercent: unknown;
  annualDiscountPercent: unknown;
  postTrialPlanId: unknown;
}

export function updateSubscriptionSettings(
  settings: SubscriptionSettings,
  input: SubscriptionSettingsInput,
  plans: readonly SubscriptionPlan[],
  now: Date,
): SubscriptionSettings {
  const postTrialPlanId =
    input.postTrialPlanId === null || input.postTrialPlanId === undefined
      ? null
      : String(input.postTrialPlanId);
  if (
    postTrialPlanId !== null &&
    !plans.some((plan) => plan.id === postTrialPlanId && plan.status === 'PUBLISHED')
  ) {
    throw invalid('postTrialPlanId', 'postTrialPlanId must name a published plan.');
  }
  return {
    trialDays: optionalInteger(input.trialDays, 'trialDays', 0, 365),
    semiannualDiscountPercent: optionalInteger(
      input.semiannualDiscountPercent,
      'semiannualDiscountPercent',
      0,
      90,
    ),
    annualDiscountPercent: optionalInteger(
      input.annualDiscountPercent,
      'annualDiscountPercent',
      0,
      90,
    ),
    postTrialPlanId,
    version: settings.version + 1,
    updatedAt: now,
  };
}

/** Prix d'une période : prix mensuel x mois, moins la remise de la durée, arrondi au dirham. */
export function periodPriceMad(
  monthlyPriceMad: number | null,
  period: BillingPeriod,
  settings: Pick<SubscriptionSettings, 'semiannualDiscountPercent' | 'annualDiscountPercent'>,
): number | null {
  if (monthlyPriceMad === null) return null;
  const discount =
    period === 'SEMIANNUAL'
      ? (settings.semiannualDiscountPercent ?? 0)
      : period === 'ANNUAL'
        ? (settings.annualDiscountPercent ?? 0)
        : 0;
  return Math.round((monthlyPriceMad * billingPeriodMonths(period) * (100 - discount)) / 100);
}

/**
 * Statut lu d'une enseigne. Sans ligne d'abonnement, elle est en essai depuis sa création ; un
 * essai fini ou une période payée échue se lit `PAST_DUE`. Une offre gratuite active n'échoit pas.
 */
export function effectiveSubscriptionStatus(input: {
  subscription: Pick<
    TenantSubscription,
    'status' | 'trialEndsAt' | 'paidUntil' | 'priceMad'
  > | null;
  tenantCreatedAt: Date;
  trialDays: number | null;
  now: Date;
}): { status: SubscriptionStatus; trialEndsAt: Date | null } {
  const { subscription, now } = input;
  if (subscription === null) {
    const trialEndsAt =
      input.trialDays === null
        ? null
        : new Date(input.tenantCreatedAt.getTime() + input.trialDays * 86_400_000);
    return {
      status: trialEndsAt !== null && trialEndsAt <= now ? 'PAST_DUE' : 'TRIAL',
      trialEndsAt,
    };
  }
  const trialEndsAt = subscription.trialEndsAt;
  if (subscription.status === 'TRIAL') {
    return {
      status: trialEndsAt !== null && trialEndsAt <= now ? 'PAST_DUE' : 'TRIAL',
      trialEndsAt,
    };
  }
  if (subscription.status === 'ACTIVE' && subscription.priceMad !== 0) {
    const paidUntil = subscription.paidUntil;
    if (paidUntil === null || paidUntil <= now) return { status: 'PAST_DUE', trialEndsAt };
  }
  return { status: subscription.status, trialEndsAt };
}

export interface AssignSubscriptionInput {
  tenantId: string;
  plan: SubscriptionPlan;
  billingPeriod: unknown;
  status: unknown;
  trialEndsAt: Date | null;
  settings: SubscriptionSettings;
  now: Date;
}

/**
 * Pose ou change l'abonnement d'une enseigne. Le prix est figé à partir de l'offre quand l'offre
 * ou la durée change ; sinon l'abonné garde son prix (un changement de prix ne le touche pas).
 */
export function assignTenantSubscription(
  current: TenantSubscription | null,
  input: AssignSubscriptionInput,
): TenantSubscription {
  const billingPeriod = oneOf(input.billingPeriod, billingPeriods, 'billingPeriod');
  const status = oneOf(input.status, storedSubscriptionStatuses, 'status');
  const offerChanged =
    current === null || current.planId !== input.plan.id || current.billingPeriod !== billingPeriod;
  if (offerChanged && input.plan.status !== 'PUBLISHED') {
    throw invalid('planId', 'Only a published plan can be subscribed.');
  }
  if (status === 'TRIAL' && input.trialEndsAt === null && input.settings.trialDays === null) {
    throw invalid('trialEndsAt', 'A trial needs an end date while the trial length is unset.');
  }
  const trialEndsAt =
    status === 'TRIAL'
      ? (input.trialEndsAt ??
        current?.trialEndsAt ??
        new Date(input.now.getTime() + (input.settings.trialDays ?? 0) * 86_400_000))
      : (current?.trialEndsAt ?? null);
  return {
    tenantId: input.tenantId,
    planId: input.plan.id,
    billingPeriod,
    priceMad: offerChanged
      ? periodPriceMad(input.plan.monthlyPriceMad, billingPeriod, input.settings)
      : current.priceMad,
    status,
    trialEndsAt,
    paidUntil: current?.paidUntil ?? null,
    version: (current?.version ?? 0) + 1,
    createdAt: current?.createdAt ?? input.now,
    updatedAt: input.now,
  };
}

export interface RecordPaymentInput {
  id: string;
  amountMad: unknown;
  method: unknown;
  reference: unknown;
  receivedAt: Date;
  recordedBy: string;
  now: Date;
}

/**
 * Enregistre un règlement reçu hors Fideleo : l'abonnement passe `ACTIVE` et sa période payée est
 * prolongée d'une durée (depuis la fin payée si elle court encore, sinon depuis la réception).
 */
export function recordSubscriptionPayment(
  subscription: TenantSubscription,
  input: RecordPaymentInput,
): { payment: SubscriptionPayment; subscription: TenantSubscription } {
  if (subscription.status === 'CANCELLED') {
    throw invalid('tenantId', 'A cancelled subscription cannot receive a payment.');
  }
  if (Number.isNaN(input.receivedAt.getTime()) || input.receivedAt > input.now) {
    throw invalid('receivedAt', 'receivedAt cannot be in the future.');
  }
  const reference =
    input.reference === null || input.reference === undefined || input.reference === ''
      ? null
      : text(input.reference, 'reference', PAYMENT_REFERENCE_MAX_LENGTH);
  const start =
    subscription.paidUntil !== null && subscription.paidUntil > input.receivedAt
      ? subscription.paidUntil
      : input.receivedAt;
  const coveredUntil = addUtcMonths(start, billingPeriodMonths(subscription.billingPeriod));
  const payment: SubscriptionPayment = {
    id: input.id,
    tenantId: subscription.tenantId,
    amountMad: integer(input.amountMad, 'amountMad', 1, PAYMENT_AMOUNT_MAX_MAD),
    method: oneOf(input.method, subscriptionPaymentMethods, 'method'),
    reference,
    receivedAt: input.receivedAt,
    coveredUntil,
    recordedBy: input.recordedBy,
    recordedAt: input.now,
    cancelledAt: null,
    cancelledBy: null,
  };
  return {
    payment,
    subscription: {
      ...subscription,
      status: 'ACTIVE',
      paidUntil: coveredUntil,
      version: subscription.version + 1,
      updatedAt: input.now,
    },
  };
}

/**
 * Annule un règlement saisi par erreur. La période payée redevient la plus lointaine couverte par
 * les règlements encore valides.
 */
export function cancelSubscriptionPayment(
  subscription: TenantSubscription,
  payments: readonly SubscriptionPayment[],
  paymentId: string,
  cancelledBy: string,
  now: Date,
): { payment: SubscriptionPayment; subscription: TenantSubscription } {
  const target = payments.find((payment) => payment.id === paymentId);
  if (!target) throw new PlatformError('PLATFORM_NOT_FOUND', 'Payment not found.');
  if (target.cancelledAt !== null) {
    throw new PlatformError('PLATFORM_VERSION_CONFLICT', 'Payment is already cancelled.');
  }
  const paidUntil = payments
    .filter((payment) => payment.id !== paymentId && payment.cancelledAt === null)
    .reduce<Date | null>(
      (latest, payment) =>
        latest === null || payment.coveredUntil > latest ? payment.coveredUntil : latest,
      null,
    );
  return {
    payment: { ...target, cancelledAt: now, cancelledBy },
    subscription: { ...subscription, paidUntil, version: subscription.version + 1, updatedAt: now },
  };
}

/** Ligne de la liste des commerces : champs d'enseigne et agrégats, aucune donnée de client. */
export interface PlatformMerchantRow {
  tenantId: string;
  tenantName: string;
  tenantStatus: string;
  createdAt: Date;
  activity: string | null;
  city: string | null;
  planCode: string | null;
  planName: string | null;
  billingPeriod: BillingPeriod | null;
  priceMad: number | null;
  subscriptionStatus: StoredSubscriptionStatus | null;
  trialEndsAt: Date | null;
  paidUntil: Date | null;
  activeMembers: number;
  lastActivityAt: Date | null;
}

export interface PlatformNetworkActivity {
  activeMembers: number;
  acceptedActivities: number;
  rewardGrants: number;
}

export interface PlatformTenantTransaction {
  findTenantCreatedAt(tenantId: string): Promise<Date | null>;
  findSubscription(tenantId: string, lock: boolean): Promise<TenantSubscription | null>;
  saveSubscription(
    subscription: TenantSubscription,
    expectedVersion: number | null,
  ): Promise<boolean>;
  listPayments(tenantId: string): Promise<readonly SubscriptionPayment[]>;
  insertPayment(payment: SubscriptionPayment): Promise<void>;
  cancelPayment(payment: SubscriptionPayment): Promise<boolean>;
  findPlan(planId: string): Promise<SubscriptionPlan | null>;
  getSettings(): Promise<SubscriptionSettings>;
  appendAudit(event: PlatformAuditEvent): Promise<void>;
}

export interface PlatformCatalogTransaction {
  listPlans(lock: boolean): Promise<readonly SubscriptionPlan[]>;
  insertPlan(plan: SubscriptionPlan): Promise<boolean>;
  updatePlan(plan: SubscriptionPlan, expectedVersion: number): Promise<boolean>;
  getSettings(lock: boolean): Promise<SubscriptionSettings>;
  updateSettings(settings: SubscriptionSettings, expectedVersion: number): Promise<boolean>;
  appendAudit(event: PlatformAuditEvent): Promise<void>;
}

export interface PlatformRepository {
  listMerchants(): Promise<readonly PlatformMerchantRow[]>;
  networkActivity(since: Date): Promise<PlatformNetworkActivity>;
  catalog<T>(operation: (transaction: PlatformCatalogTransaction) => Promise<T>): Promise<T>;
  tenant<T>(
    tenantId: string,
    operation: (transaction: PlatformTenantTransaction) => Promise<T>,
  ): Promise<T>;
}
