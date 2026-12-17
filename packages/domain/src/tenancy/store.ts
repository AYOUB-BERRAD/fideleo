import {
  type AuditEvent,
  type BrandConfiguration,
  type Tenant,
  validateBrandConfiguration,
} from './tenant';

export const storeStatuses = ['ACTIVE', 'SUSPENDED'] as const;
export type StoreStatus = (typeof storeStatuses)[number];
export const weekdays = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type Weekday = (typeof weekdays)[number];

export interface OpeningInterval {
  opensAt: string;
  closesAt: string;
}

export type WeeklyHours = Record<Weekday, OpeningInterval[]>;

export interface Store {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  timezone: string;
  status: StoreStatus;
  hours: WeeklyHours;
  brandOverride: BrandConfiguration | null;
  /** Lien d'avis Google du magasin (FID-86), proposé de façon neutre sur la carte Wallet. */
  googleReviewUrl: string | null;
  version: bigint;
  createdAt: Date;
  updatedAt: Date;
  suspendedAt: Date | null;
}

export type StoreErrorCode =
  | 'ONBOARDING_PUBLICATION_IN_PROGRESS'
  | 'STORE_CODE_CONFLICT'
  | 'STORE_INVALID'
  | 'STORE_NOT_FOUND'
  | 'STORE_NOT_OPERATIONAL'
  | 'STORE_TENANT_MISMATCH'
  | 'STORE_VERSION_CONFLICT';

export class StoreError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

function invalid(message: string): never {
  throw new StoreError('STORE_INVALID', message);
}

export function normalizeStoreCode(value: string): string {
  const code = value
    .trim()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .replace(/-{2,}/gu, '-');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(code) || code.length < 2 || code.length > 32) {
    return invalid('Store code must contain 2 to 32 lowercase letters, digits, or hyphens.');
  }
  return code;
}

export function validateTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format();
    return value;
  } catch {
    return invalid('Store timezone must be a valid IANA timezone.');
  }
}

function minuteOfDay(value: string): number {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)) return invalid('Opening hours must use HH:mm.');
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

export function validateWeeklyHours(hours: WeeklyHours): WeeklyHours {
  const keys = Object.keys(hours);
  if (keys.length !== weekdays.length || keys.some((key) => !weekdays.includes(key as Weekday))) {
    return invalid('Weekly hours must define exactly all seven weekdays.');
  }
  const result = {} as WeeklyHours;
  for (const day of weekdays) {
    const intervals = hours[day];
    if (!Array.isArray(intervals) || intervals.length > 4)
      return invalid(`Invalid opening hours for ${day}.`);
    const normalized = intervals.map((interval) => ({ ...interval }));
    let previousClose = -1;
    for (const interval of normalized) {
      const open = minuteOfDay(interval.opensAt);
      const close = minuteOfDay(interval.closesAt);
      if (open >= close || open < previousClose)
        return invalid(`Overlapping or inverted opening hours for ${day}.`);
      previousClose = close;
    }
    result[day] = normalized;
  }
  return result;
}

/**
 * Hôtes Google acceptés pour un lien d'avis (FID-86) : lien « Demander des avis » de la fiche
 * d'établissement, formulaire d'avis par identifiant de lieu, ou lien court Google Maps.
 */
export const googleReviewHosts = [
  'g.page',
  'search.google.com',
  'www.google.com',
  'google.com',
  'maps.google.com',
  'maps.app.goo.gl',
  'goo.gl',
] as const;
export const maximumGoogleReviewUrlLength = 500;

/** Lien d'avis normalisé (https, hôte Google, sans identifiants ni port), ou null s'il est vide. */
export function normalizeGoogleReviewUrl(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maximumGoogleReviewUrlLength || /[\s\p{Cc}]/u.test(trimmed))
    return invalid('Google review link must be a single https link of at most 500 characters.');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return invalid('Google review link must be a valid https link.');
  }
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    !(googleReviewHosts as readonly string[]).includes(url.hostname.toLowerCase())
  )
    return invalid('Google review link must be an https link to Google.');
  const normalized = url.href;
  if (normalized.length > maximumGoogleReviewUrlLength)
    return invalid('Google review link must be at most 500 characters.');
  return normalized;
}

export interface NewStore {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  timezone: string;
  hours: WeeklyHours;
  brandOverride: BrandConfiguration | null;
  googleReviewUrl?: string | null;
  now: Date;
}

export function createStore(input: NewStore): Store {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 120) invalid('Store name must contain 1 to 120 characters.');
  if (Number.isNaN(input.now.getTime())) invalid('Store timestamp is invalid.');
  return {
    id: input.id,
    tenantId: input.tenantId,
    name,
    code: normalizeStoreCode(input.code),
    timezone: validateTimezone(input.timezone),
    status: 'ACTIVE',
    hours: validateWeeklyHours(input.hours),
    brandOverride: input.brandOverride ? validateBrandConfiguration(input.brandOverride) : null,
    googleReviewUrl: normalizeGoogleReviewUrl(input.googleReviewUrl),
    version: 1n,
    createdAt: new Date(input.now),
    updatedAt: new Date(input.now),
    suspendedAt: null,
  };
}

export function reconstituteStore(store: Store): Store {
  const base = createStore({
    id: store.id,
    tenantId: store.tenantId,
    name: store.name,
    code: store.code,
    timezone: store.timezone,
    hours: store.hours,
    brandOverride: store.brandOverride,
    googleReviewUrl: store.googleReviewUrl,
    now: store.createdAt,
  });
  if (
    !storeStatuses.includes(store.status) ||
    store.version < 1n ||
    Number.isNaN(store.updatedAt.getTime())
  ) {
    return invalid('Stored store state is invalid.');
  }
  if ((store.status === 'SUSPENDED') !== Boolean(store.suspendedAt))
    return invalid('Stored store status timestamp is invalid.');
  return {
    ...base,
    status: store.status,
    version: store.version,
    updatedAt: new Date(store.updatedAt),
    suspendedAt: store.suspendedAt ? new Date(store.suspendedAt) : null,
  };
}

export interface StoreUpdate {
  name?: string;
  timezone?: string;
  hours?: WeeklyHours;
  brandOverride?: BrandConfiguration | null;
  /** null retire le lien ; absent le conserve. */
  googleReviewUrl?: string | null;
  status?: StoreStatus;
}

export function updateStore(store: Store, update: StoreUpdate, now: Date): Store {
  if (Number.isNaN(now.getTime()) || now < store.updatedAt)
    return invalid('Store update timestamp is invalid.');
  const status = update.status ?? store.status;
  return reconstituteStore({
    ...store,
    name: update.name?.trim() ?? store.name,
    timezone: update.timezone ?? store.timezone,
    hours: update.hours ?? store.hours,
    brandOverride: update.brandOverride === undefined ? store.brandOverride : update.brandOverride,
    googleReviewUrl:
      update.googleReviewUrl === undefined ? store.googleReviewUrl : update.googleReviewUrl,
    status,
    version: store.version + 1n,
    updatedAt: new Date(now),
    suspendedAt: status === 'SUSPENDED' ? (store.suspendedAt ?? new Date(now)) : null,
  });
}

export function assertStoreBelongsToTenant(store: Store, tenantId: string): void {
  if (store.tenantId !== tenantId)
    throw new StoreError('STORE_TENANT_MISMATCH', 'Store does not belong to tenant.');
}

export function assertStoreOperational(store: Store): void {
  if (store.status !== 'ACTIVE')
    throw new StoreError('STORE_NOT_OPERATIONAL', 'Store is not operational.');
}

export function resolveStoreBrand(
  store: Store,
  tenant: Tenant,
): { configuration: BrandConfiguration; source: 'STORE' | 'TENANT' } {
  assertStoreBelongsToTenant(store, tenant.id);
  return store.brandOverride
    ? { configuration: { ...store.brandOverride }, source: 'STORE' }
    : { configuration: { ...tenant.brandConfiguration }, source: 'TENANT' };
}

export interface StoreTransaction {
  findTenantById(id: string, lock?: boolean): Promise<Tenant | null>;
  insertStore(store: Store): Promise<void>;
  findStoreById(tenantId: string, storeId: string, lock?: boolean): Promise<Store | null>;
  updateStore(store: Store, expectedVersion: bigint): Promise<void>;
  appendAuditEvent(event: AuditEvent): Promise<void>;
}

export interface StoreRepository {
  transaction<T>(
    tenantId: string,
    operation: (transaction: StoreTransaction) => Promise<T>,
  ): Promise<T>;
}
