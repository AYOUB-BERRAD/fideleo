import { validateLoyaltyUnit, type LoyaltyUnit } from './ledger';

const iso4217Currencies = new Set(Intl.supportedValuesOf('currency'));

export const activityKinds = ['VISIT', 'PURCHASE'] as const;
export type ActivityKind = (typeof activityKinds)[number];

export const activitySources = ['STAFF', 'POS'] as const;
export type ActivitySource = (typeof activitySources)[number];

export const activityStatuses = ['RECEIVED', 'ACCEPTED', 'REJECTED'] as const;
export type ActivityStatus = (typeof activityStatuses)[number];

export interface Activity {
  id: string;
  tenantId: string;
  membershipId: string;
  storeId: string;
  programVersionId: string;
  kind: ActivityKind;
  source: ActivitySource;
  sourceRef: string;
  occurredAt: Date;
  receivedAt: Date;
  status: ActivityStatus;
  observedMinor: bigint | null;
  currency: string | null;
  unit: LoyaltyUnit;
  earnedQuantity: bigint;
}

export interface RecordActivityCommand {
  tenantId: string;
  idempotencyKey: string;
  requestId: string;
  actorRef: string;
  membershipId: string;
  storeId: string;
  kind: ActivityKind;
  source: ActivitySource;
  sourceRef: string;
  occurredAt: Date;
  observedMinor: bigint | null;
  currency: string | null;
}

export interface ActivityResult {
  activityId: string;
  status: 'ACCEPTED';
  programVersionId: string;
  programVersion: number;
  unit: LoyaltyUnit;
  earnedQuantity: string;
  accountId: string;
  ledgerEntryId: string;
  balance: string;
  occurredAt: string;
}

export interface ActivityCommandGateway {
  record(command: RecordActivityCommand): Promise<{ replayed: boolean; result: ActivityResult }>;
  explainHistorical(
    tenantId: string,
    activityId: string,
  ): Promise<{ unit: LoyaltyUnit; earnedQuantity: string }>;
}

/** Bornes d'un passage saisi en caisse (ADR-023 §7). */
export interface CounterVisitPolicy {
  /** Un même client ne gagne qu'une fois dans ce délai et ce magasin. */
  duplicateWindowMs: number;
  /** Ancienneté maximale : un passage gardé hors ligne vit 24 heures, plus une marge d'envoi. */
  maximumAgeMs: number;
  /** Avance d'horloge tolérée : au-delà, l'heure de l'appareil n'a plus de sens. */
  maximumClockLeadMs: number;
}

export const counterVisitPolicy: CounterVisitPolicy = {
  duplicateWindowMs: 10 * 60_000,
  maximumAgeMs: 25 * 60 * 60_000,
  maximumClockLeadMs: 24 * 60 * 60_000,
};

/**
 * Heure retenue pour un passage en caisse. Une tablette en avance ne doit pas empêcher de
 * travailler : le passage prend alors l'heure de réception du serveur.
 */
export function counterVisitOccurredAt(
  occurredAt: Date,
  receivedAt: Date,
  policy: CounterVisitPolicy,
): Date {
  const age = receivedAt.getTime() - occurredAt.getTime();
  if (Number.isNaN(age) || age > policy.maximumAgeMs || -age > policy.maximumClockLeadMs) {
    return invalid('The visit time is too far from the server time.');
  }
  return age < 0 ? new Date(receivedAt) : occurredAt;
}

export type ActivityErrorCode =
  | 'ACTIVITY_INVALID'
  | 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE'
  | 'ACTIVITY_SOURCE_CONFLICT'
  | 'ACTIVITY_VISIT_TOO_SOON'
  | 'PROGRAM_VERSION_NOT_AVAILABLE'
  | 'STORE_NOT_OPERATIONAL';

export class ActivityError extends Error {
  constructor(
    readonly code: ActivityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ActivityError';
  }
}

function invalid(message: string): never {
  throw new ActivityError('ACTIVITY_INVALID', message);
}

function timestamp(value: Date, field: string): Date {
  if (Number.isNaN(value.getTime())) return invalid(`${field} is invalid.`);
  return new Date(value);
}

export function validateActivitySourceRef(value: string): string {
  if (value.length < 1 || value.length > 200 || value.trim() !== value || /\p{Cc}/u.test(value)) {
    return invalid(
      'Activity source reference must contain 1 to 200 non-control characters without outer whitespace.',
    );
  }
  return value;
}

export function createAcceptedActivity(input: Omit<Activity, 'status'>): Activity {
  if (!activityKinds.includes(input.kind) || !activitySources.includes(input.source)) {
    return invalid('Activity kind or source is invalid.');
  }
  const occurredAt = timestamp(input.occurredAt, 'Activity occurrence timestamp');
  const receivedAt = timestamp(input.receivedAt, 'Activity receipt timestamp');
  if (receivedAt < occurredAt) return invalid('Activity cannot be received before it occurred.');
  if (input.earnedQuantity <= 0n) return invalid('Activity earned quantity must be positive.');

  if (input.source === 'STAFF') {
    if (input.kind !== 'VISIT' || input.observedMinor !== null || input.currency !== null) {
      return invalid('A Staff activity must be a VISIT without POS amount or currency.');
    }
  } else if (input.kind === 'VISIT') {
    if (input.observedMinor !== null || input.currency !== null) {
      return invalid('A POS VISIT must not contain an amount or currency.');
    }
  } else if (
    input.kind !== 'PURCHASE' ||
    input.observedMinor === null ||
    input.observedMinor <= 0n ||
    input.observedMinor > 9_223_372_036_854_775_807n ||
    input.currency === null ||
    !/^[A-Z]{3}$/u.test(input.currency) ||
    !iso4217Currencies.has(input.currency)
  ) {
    return invalid('A POS PURCHASE must contain a positive bigint amount and currency.');
  }

  return {
    ...input,
    sourceRef: validateActivitySourceRef(input.sourceRef),
    occurredAt,
    receivedAt,
    status: 'ACCEPTED',
    unit: validateLoyaltyUnit(input.unit),
  };
}

export function reconstituteActivity(activity: Activity): Activity {
  if (activity.status !== 'ACCEPTED') return invalid('Stored Activity status is invalid.');
  return createAcceptedActivity(activity);
}
