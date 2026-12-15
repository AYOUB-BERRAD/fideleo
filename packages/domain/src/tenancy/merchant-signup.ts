/**
 * FID-81 : inscription commerçant en libre-service.
 *
 * Une personne connectée par WorkOS (Google, Apple ou e-mail) crée seule son enseigne. Le profil
 * commerce garde ce que l'enseigne ne porte pas : le métier, la ville, le quartier et le numéro
 * WhatsApp du commerce (jamais celui d'un client).
 */
import type { ExternalStaffIdentity, StaffMembership, StaffUser } from './staff-access';
import type { AuditEvent, Tenant } from './tenant';

export const businessActivities = [
  'CAFE',
  'BARBER',
  'BEAUTY_INSTITUTE',
  'DRY_CLEANING',
  'BAKERY',
  'CAR_WASH',
  'GYM',
  'OTHER',
] as const;
export type BusinessActivity = (typeof businessActivities)[number];

export const BUSINESS_NAME_MAX_LENGTH = 120;
export const BUSINESS_CITY_MAX_LENGTH = 80;
export const BUSINESS_DISTRICT_MAX_LENGTH = 80;

export type MerchantSignupErrorCode = 'MERCHANT_SIGNUP_INVALID';

export class MerchantSignupError extends Error {
  constructor(
    readonly code: MerchantSignupErrorCode,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = 'MerchantSignupError';
  }
}

export interface TenantBusinessProfile {
  tenantId: string;
  activity: BusinessActivity;
  city: string;
  district: string | null;
  /** Numéro marocain au format E.164 : +212 suivi de 9 chiffres commençant par 5, 6 ou 7. */
  whatsappPhone: string;
  createdAt: Date;
  updatedAt: Date;
}

const controlCharacters = /\p{Cc}/u;

function text(value: string, field: string, max: number): string {
  const normalized = value.trim().replace(/\s+/gu, ' ');
  if (normalized.length < 1 || normalized.length > max || controlCharacters.test(normalized)) {
    throw new MerchantSignupError(
      'MERCHANT_SIGNUP_INVALID',
      `${field} must contain 1 to ${max} characters.`,
      field,
    );
  }
  return normalized;
}

/**
 * Accepte « 06 12 34 56 78 », « 612345678 », « +212 6 12 34 56 78 » ou « 00212612345678 » et
 * renvoie « +212612345678 ». Les fixes (05) sont acceptés : un commerce répond souvent sur son fixe.
 */
export function normalizeMoroccanWhatsappPhone(value: string): string {
  const digits = value.replace(/[\s.\-()]/gu, '');
  const match = /^(?:\+212|00212|0)?([5-7]\d{8})$/u.exec(digits);
  if (!match?.[1]) {
    throw new MerchantSignupError(
      'MERCHANT_SIGNUP_INVALID',
      'whatsappPhone must be a Moroccan number.',
      'whatsappPhone',
    );
  }
  return `+212${match[1]}`;
}

/** Base d'identifiant d'enseigne lisible : « Café Atlas » devient « cafe-atlas ». */
export function merchantSlugBase(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 40)
    .replace(/-+$/u, '');
  return base.length >= 3 ? base : 'commerce';
}

export interface MerchantSignupInput {
  tenantId: string;
  businessName: string;
  activity: string;
  city: string;
  district?: string | null;
  whatsappPhone: string;
  now: Date;
}

export function createTenantBusinessProfile(
  input: MerchantSignupInput,
): TenantBusinessProfile & { businessName: string } {
  if (!(businessActivities as readonly string[]).includes(input.activity)) {
    throw new MerchantSignupError(
      'MERCHANT_SIGNUP_INVALID',
      'activity is not supported.',
      'activity',
    );
  }
  const district =
    input.district === undefined || input.district === null || input.district.trim() === ''
      ? null
      : text(input.district, 'district', BUSINESS_DISTRICT_MAX_LENGTH);
  return {
    tenantId: input.tenantId,
    businessName: text(input.businessName, 'businessName', BUSINESS_NAME_MAX_LENGTH),
    activity: input.activity as BusinessActivity,
    city: text(input.city, 'city', BUSINESS_CITY_MAX_LENGTH),
    district,
    whatsappPhone: normalizeMoroccanWhatsappPhone(input.whatsappPhone),
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export interface MerchantSignupTransaction {
  ensureStaffUser(candidate: StaffUser): Promise<StaffUser>;
  insertTenant(tenant: Tenant): Promise<void>;
  insertStaffMembership(membership: StaffMembership): Promise<void>;
  insertBusinessProfile(profile: TenantBusinessProfile): Promise<void>;
  appendAuditEvent(event: AuditEvent): Promise<void>;
}

/** Enseigne créée par l'inscription mais encore sans magasin actif : son Owner la reprend. */
export interface PendingMerchantSignup {
  tenantId: string;
  tenantName: string;
  createdAt: Date;
}

export interface MerchantSignupRepository {
  listPending(identity: ExternalStaffIdentity): Promise<readonly PendingMerchantSignup[]>;
  transaction<T>(
    tenantId: string,
    operation: (transaction: MerchantSignupTransaction) => Promise<T>,
  ): Promise<T>;
}
