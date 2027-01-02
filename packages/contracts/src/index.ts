import { z } from 'zod';
import {
  decimalIntegerSchema,
  iso4217CurrencySchema,
  nonNegativeDecimalIntegerSchema,
  positiveDecimalIntegerSchema,
  postgresNonNegativeBigintSchema,
  postgresPositiveBigintSchema,
  isoDateTime,
} from './scalars';

export {
  decimalIntegerSchema,
  iso4217CurrencyCodes,
  iso4217CurrencySchema,
  nonNegativeDecimalIntegerSchema,
  positiveDecimalIntegerSchema,
  postgresPositiveBigintPattern,
} from './scalars';
export * from './pos';
export * from './store-terminals';
export * from './merchant-signup';
export * from './platform';
export * from './wallet-cards';
export * from './wallet-card-design';
export * from './customer-contacts';
const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/u)
  .transform((value) => value.toUpperCase());

export const tenantBrandConfigurationSchema = z
  .object({
    primaryColor: hexColorSchema,
    secondaryColor: hexColorSchema.optional(),
    logoUrl: z
      .string()
      .url()
      .refine((value) => new URL(value).protocol === 'https:', 'logoUrl must use HTTPS')
      .optional(),
  })
  .strict();

export const createTenantRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().trim().min(1).max(100),
    locale: z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u),
    brandConfiguration: tenantBrandConfigurationSchema,
  })
  .strict();

export type CreateTenantRequest = z.infer<typeof createTenantRequestSchema>;

export const tenantResponseSchema = z
  .object({
    id: z.guid(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(['ACTIVE', 'SUSPENDED']),
    locale: z.string(),
    brandConfiguration: tenantBrandConfigurationSchema,
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    suspendedAt: isoDateTime().nullable(),
  })
  .strict();

export type TenantResponse = z.infer<typeof tenantResponseSchema>;

export function parseCreateTenantRequest(value: unknown): CreateTenantRequest {
  return createTenantRequestSchema.parse(value);
}

const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

export const openingIntervalSchema = z
  .object({
    opensAt: timeSchema,
    closesAt: timeSchema,
  })
  .strict();

const weekdayHoursSchema = z
  .array(openingIntervalSchema)
  .max(4)
  .superRefine((intervals, context) => {
    let previousClose = '';
    intervals.forEach((interval, index) => {
      if (interval.opensAt >= interval.closesAt || interval.opensAt < previousClose) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Opening intervals must be ordered, non-overlapping, and close on the same day.',
          path: [index],
        });
      }
      previousClose = interval.closesAt;
    });
  });

export const weeklyHoursSchema = z
  .object({
    monday: weekdayHoursSchema,
    tuesday: weekdayHoursSchema,
    wednesday: weekdayHoursSchema,
    thursday: weekdayHoursSchema,
    friday: weekdayHoursSchema,
    saturday: weekdayHoursSchema,
    sunday: weekdayHoursSchema,
  })
  .strict();

export type WeeklyHours = z.infer<typeof weeklyHoursSchema>;

const timezoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  }, 'timezone must be a valid IANA timezone');

export const createStoreRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().min(1).max(100),
    timezone: timezoneSchema,
    hours: weeklyHoursSchema,
    brandConfiguration: tenantBrandConfigurationSchema.nullable().default(null),
  })
  .strict();

export type CreateStoreRequest = z.infer<typeof createStoreRequestSchema>;

export const updateStoreRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    timezone: timezoneSchema.optional(),
    hours: weeklyHoursSchema.optional(),
    brandConfiguration: tenantBrandConfigurationSchema.nullable().optional(),
    // FID-86 : lien d'avis Google ; null ou chaîne vide le retire, l'hôte est vérifié par le domaine.
    googleReviewUrl: z.string().trim().max(500).nullable().optional(),
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one store field is required.');

export type UpdateStoreRequest = z.infer<typeof updateStoreRequestSchema>;

export const storeResponseSchema = z
  .object({
    id: z.guid(),
    tenantId: z.guid(),
    name: z.string(),
    code: z.string(),
    timezone: z.string(),
    status: z.enum(['ACTIVE', 'SUSPENDED']),
    hours: weeklyHoursSchema,
    brandOverride: tenantBrandConfigurationSchema.nullable(),
    brandConfiguration: tenantBrandConfigurationSchema,
    brandSource: z.enum(['TENANT', 'STORE']),
    googleReviewUrl: z.string().nullable(),
    version: z.string().regex(/^[1-9]\d*$/u),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    suspendedAt: isoDateTime().nullable(),
  })
  .strict();

export type StoreResponse = z.infer<typeof storeResponseSchema>;

export function parseCreateStoreRequest(value: unknown): CreateStoreRequest {
  return createStoreRequestSchema.parse(value);
}

export function parseUpdateStoreRequest(value: unknown): UpdateStoreRequest {
  return updateStoreRequestSchema.parse(value);
}

export const merchantOnboardingStepSchema = z.enum([
  'BRAND',
  'STORE',
  'PROGRAM',
  'REWARD',
  'TEAM',
  'REVIEW',
]);
export const merchantOnboardingStatusSchema = z.enum(['DRAFT', 'READY', 'COMPLETED']);
export const merchantOnboardingPublicationStepSchema = z.enum([
  'NONE',
  'PUBLICATION_RESERVED',
  'PROGRAM_PUBLISHED',
  'REWARD_PUBLISHED',
  'COMPLETED',
]);
const onboardingRewardConditionsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ALWAYS') }).strict(),
  z.object({ kind: z.literal('TERMS'), summary: z.string().trim().min(1).max(500) }).strict(),
]);

export const merchantOnboardingDraftSchema = z
  .object({
    brand: tenantBrandConfigurationSchema.optional(),
    store: createStoreRequestSchema.omit({ brandConfiguration: true }).optional(),
    program: z
      .object({
        mode: z.enum(['POINTS', 'VISITS']),
        timezone: timezoneSchema,
        pointsPerActivity: z.number().int().min(1).max(1_000_000).optional(),
      })
      .strict()
      .superRefine((value, context) => {
        if (value.mode === 'POINTS' && value.pointsPerActivity === undefined) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['pointsPerActivity'],
            message: 'pointsPerActivity is required for POINTS.',
          });
        }
        if (value.mode === 'VISITS' && value.pointsPerActivity !== undefined) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['pointsPerActivity'],
            message: 'pointsPerActivity is not allowed for VISITS.',
          });
        }
      })
      .optional(),
    reward: z
      .object({
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().min(1).max(1_000),
        costUnits: postgresPositiveBigintSchema,
        conditions: onboardingRewardConditionsSchema,
        stock: z.discriminatedUnion('mode', [
          z.object({ mode: z.literal('UNLIMITED') }).strict(),
          z
            .object({
              mode: z.literal('BOUNDED'),
              quantity: postgresPositiveBigintSchema,
            })
            .strict(),
        ]),
      })
      .strict()
      .optional(),
    teamDeferred: z.boolean().optional(),
  })
  .strict();

export type MerchantOnboardingDraft = z.infer<typeof merchantOnboardingDraftSchema>;

export const updateMerchantOnboardingRequestSchema = z
  .object({
    currentStep: merchantOnboardingStepSchema,
    draft: merchantOnboardingDraftSchema,
  })
  .strict();
export type UpdateMerchantOnboardingRequest = z.infer<typeof updateMerchantOnboardingRequestSchema>;

export const merchantOnboardingResourceResponseSchema = z
  .object({
    storeId: z.guid().nullable(),
    programId: z.guid().nullable(),
    programVersionId: z.guid().nullable(),
    rewardId: z.guid().nullable(),
    rewardVersionId: z.guid().nullable(),
  })
  .strict();

export const merchantOnboardingResponseSchema = z
  .object({
    id: z.guid(),
    tenantId: z.guid(),
    status: merchantOnboardingStatusSchema,
    currentStep: merchantOnboardingStepSchema,
    publicationStep: merchantOnboardingPublicationStepSchema,
    version: positiveDecimalIntegerSchema,
    draft: merchantOnboardingDraftSchema,
    resources: merchantOnboardingResourceResponseSchema,
    startedAt: isoDateTime(),
    updatedAt: isoDateTime(),
    completedAt: isoDateTime().nullable(),
  })
  .strict();
export type MerchantOnboardingResponse = z.infer<typeof merchantOnboardingResponseSchema>;

export const onboardingReadinessCodeSchema = z.enum([
  'TENANT_OPERATIONAL',
  'OWNER_AUTHORIZED',
  'STORE_OPERATIONAL',
  'PROGRAM_DRAFT_VALID',
  'PROGRAM_PREVIEW_VALID',
  'PROGRAM_RULE_CONFIGURED',
  'REWARD_DRAFT_VALID',
  'REWARD_UNIT_MATCHES',
  'REWARD_STOCK_CONFIGURED',
]);
export const onboardingReadinessResponseSchema = z
  .object({
    ready: z.boolean(),
    checks: z.array(
      z
        .object({
          code: onboardingReadinessCodeSchema,
          status: z.enum(['PASS', 'FAIL']),
          detail: z.string().min(1).max(240),
        })
        .strict(),
    ),
  })
  .strict();
export type OnboardingReadinessResponse = z.infer<typeof onboardingReadinessResponseSchema>;

export const publishMerchantOnboardingRequestSchema = z
  .object({ confirmed: z.literal(true) })
  .strict();

export function parseUpdateMerchantOnboardingRequest(
  value: unknown,
): UpdateMerchantOnboardingRequest {
  return updateMerchantOnboardingRequestSchema.parse(value);
}

export function parsePublishMerchantOnboardingRequest(value: unknown): { confirmed: true } {
  return publishMerchantOnboardingRequestSchema.parse(value);
}

export const customerResponseSchema = z
  .object({
    id: z.guid(),
    verifiedEmail: z.string().email(),
    emailVerifiedAt: isoDateTime(),
    status: z.enum(['ACTIVE', 'CLOSED']),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .strict();

export type CustomerResponse = z.infer<typeof customerResponseSchema>;

export const customerSessionResponseSchema = z
  .object({
    customer: customerResponseSchema,
    authenticatedAt: isoDateTime().nullable(),
  })
  .strict();

export type CustomerSessionResponse = z.infer<typeof customerSessionResponseSchema>;

const sessionTokensSchema = z
  .object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: isoDateTime(),
  })
  .strict();

export const customerAuthenticationResponseSchema = z
  .object({ customer: customerResponseSchema, session: sessionTokensSchema })
  .strict();

export type CustomerAuthenticationResponse = z.infer<typeof customerAuthenticationResponseSchema>;

export const customerCodeExchangeRequestSchema = z
  .object({
    code: z.string().min(1).max(2048),
    codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/u),
  })
  .strict();

export type CustomerCodeExchangeRequest = z.infer<typeof customerCodeExchangeRequestSchema>;

export const customerRefreshRequestSchema = z
  .object({ refreshToken: z.string().min(1).max(4096) })
  .strict();

export type CustomerRefreshRequest = z.infer<typeof customerRefreshRequestSchema>;

export const customerRecoveryRequestSchema = z
  .object({ email: z.string().trim().email().max(320) })
  .strict();

export type CustomerRecoveryRequest = z.infer<typeof customerRecoveryRequestSchema>;

export const customerRecoveryAcceptedSchema = z.object({ status: z.literal('accepted') }).strict();

export function parseCustomerCodeExchangeRequest(value: unknown): CustomerCodeExchangeRequest {
  return customerCodeExchangeRequestSchema.parse(value);
}

export function parseCustomerRefreshRequest(value: unknown): CustomerRefreshRequest {
  return customerRefreshRequestSchema.parse(value);
}

export function parseCustomerRecoveryRequest(value: unknown): CustomerRecoveryRequest {
  return customerRecoveryRequestSchema.parse(value);
}

export const joinMembershipRequestSchema = z.object({}).strict();
export type JoinMembershipRequest = z.infer<typeof joinMembershipRequestSchema>;

export function parseJoinMembershipRequest(value: unknown): JoinMembershipRequest {
  return joinMembershipRequestSchema.parse(value ?? {});
}

export const membershipResponseSchema = z
  .object({
    membershipId: z.guid(),
    tenantId: z.guid(),
    status: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    suspendedAt: isoDateTime().nullable(),
    closedAt: isoDateTime().nullable(),
    reactivatedAt: isoDateTime().nullable(),
  })
  .strict();

export type MembershipResponse = z.infer<typeof membershipResponseSchema>;

export const membershipListResponseSchema = z
  .object({
    items: z.array(membershipResponseSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();

export type MembershipListResponse = z.infer<typeof membershipListResponseSchema>;

export const membershipListQuerySchema = z
  .object({
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export type MembershipListQuery = z.infer<typeof membershipListQuerySchema>;

export function parseMembershipListQuery(value: unknown): MembershipListQuery {
  return membershipListQuerySchema.parse(value);
}

export const customerLoyaltyHistoryQuerySchema = z
  .object({
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export type CustomerLoyaltyHistoryQuery = z.infer<typeof customerLoyaltyHistoryQuerySchema>;

const customerLoyaltyActivitySourceSchema = z
  .object({
    kind: z.literal('ACTIVITY'),
    activityId: z.guid(),
    activityKind: z.enum(['VISIT', 'PURCHASE']),
    activityOccurredAt: isoDateTime(),
    originalQuantity: positiveDecimalIntegerSchema,
    storeId: z.guid(),
    storeName: z.string(),
  })
  .strict();

const customerLoyaltyAdjustmentSourceSchema = z
  .object({
    kind: z.literal('ADJUSTMENT'),
    adjustmentId: z.guid(),
    adjustmentKind: z.enum(['RETURN', 'CORRECTION']),
    activityId: z.guid(),
    activityKind: z.enum(['VISIT', 'PURCHASE']),
    activityOccurredAt: isoDateTime(),
    originalQuantity: positiveDecimalIntegerSchema,
    storeId: z.guid(),
    storeName: z.string(),
  })
  .strict();

const customerLoyaltyRewardSourceSchema = z
  .object({
    kind: z.literal('REWARD_FULFILLMENT'),
    redemptionId: z.guid(),
    rewardName: z.string(),
    storeId: z.guid(),
    storeName: z.string(),
  })
  .strict();

export const customerLoyaltyHistorySourceSchema = z.discriminatedUnion('kind', [
  customerLoyaltyActivitySourceSchema,
  customerLoyaltyAdjustmentSourceSchema,
  customerLoyaltyRewardSourceSchema,
  z.object({ kind: z.literal('EXPIRATION') }).strict(),
  z.object({ kind: z.literal('OTHER') }).strict(),
]);

export const customerLoyaltyHistoryEntrySchema = z
  .object({
    ledgerEntryId: z.guid(),
    entryKind: z.enum(['CREDIT', 'DEBIT']),
    quantity: decimalIntegerSchema,
    occurredAt: isoDateTime(),
    recordedAt: isoDateTime(),
    source: customerLoyaltyHistorySourceSchema,
  })
  .strict();

export const customerLoyaltyResponseSchema = z
  .object({
    membershipId: z.guid(),
    membershipStatus: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
    programName: z.string(),
    programStatus: z.enum(['ACTIVE', 'RETIRED']),
    unit: z.enum(['POINTS', 'VISITS']),
    balance: decimalIntegerSchema,
    available: nonNegativeDecimalIntegerSchema,
    debt: nonNegativeDecimalIntegerSchema,
    activeHolds: nonNegativeDecimalIntegerSchema,
    asOf: isoDateTime(),
    tier: z.lazy(() => membershipTierResponseSchema),
    history: z
      .object({
        items: z.array(customerLoyaltyHistoryEntrySchema),
        nextCursor: z.string().nullable(),
      })
      .strict(),
  })
  .strict();

export type CustomerLoyaltyResponse = z.infer<typeof customerLoyaltyResponseSchema>;

export function parseCustomerLoyaltyHistoryQuery(value: unknown): CustomerLoyaltyHistoryQuery {
  return customerLoyaltyHistoryQuerySchema.parse(value);
}

export const customerMerchantDirectoryQuerySchema = z
  .object({
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    query: z.string().trim().max(120).default(''),
  })
  .strict();

export type CustomerMerchantDirectoryQuery = z.infer<typeof customerMerchantDirectoryQuerySchema>;

export function parseCustomerMerchantDirectoryQuery(
  value: unknown,
): CustomerMerchantDirectoryQuery {
  return customerMerchantDirectoryQuerySchema.parse(value);
}

export const customerMerchantResponseSchema = z
  .object({
    tenantId: z.guid(),
    name: z.string().min(1).max(120),
    programId: z.guid(),
    programName: z.string().min(1).max(120),
    unit: z.enum(['POINTS', 'VISITS']),
    stores: z.array(z.object({ storeId: z.guid(), name: z.string().min(1).max(120) }).strict()),
    membershipId: z.guid().nullable(),
    membershipStatus: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']).nullable(),
  })
  .strict();

export type CustomerMerchantResponse = z.infer<typeof customerMerchantResponseSchema>;

export const customerMerchantListResponseSchema = z
  .object({ items: z.array(customerMerchantResponseSchema), nextCursor: z.string().nullable() })
  .strict();

export type CustomerMerchantListResponse = z.infer<typeof customerMerchantListResponseSchema>;

export const businessMembershipProfileSchema = membershipResponseSchema
  .extend({ verifiedEmail: z.string().email().nullable() })
  .strict();

export type BusinessMembershipProfileResponse = z.infer<typeof businessMembershipProfileSchema>;

export const customerQrTokenResponseSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{32}$/u),
    expiresAt: isoDateTime(),
  })
  .strict();

export type CustomerQrTokenResponse = z.infer<typeof customerQrTokenResponseSchema>;

export const businessQrResolutionRequestSchema = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{32}$/u),
    tenantId: z.guid(),
    storeId: z.guid(),
  })
  .strict();

export type BusinessQrResolutionRequest = z.infer<typeof businessQrResolutionRequestSchema>;

export function parseBusinessQrResolutionRequest(value: unknown): BusinessQrResolutionRequest {
  return businessQrResolutionRequestSchema.parse(value);
}

const qrResolutionBaseSchema = z.object({
  resolutionId: z.guid(),
  expiresAt: isoDateTime(),
});

export const businessQrResolutionResponseSchema = z.discriminatedUnion('status', [
  qrResolutionBaseSchema
    .extend({
      status: z.literal('MEMBERSHIP_FOUND'),
      membershipId: z.guid(),
      membershipStatus: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
    })
    .strict(),
  qrResolutionBaseSchema.extend({ status: z.literal('MEMBERSHIP_REQUIRED') }).strict(),
]);

export type BusinessQrResolutionResponse = z.infer<typeof businessQrResolutionResponseSchema>;

export const businessOperationContextSchema = z
  .object({
    tenantId: z.guid(),
    tenantName: z.string().min(1).max(120),
    staffMembershipId: z.guid(),
    role: z.enum(['OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST']),
    stores: z.array(
      z
        .object({
          storeId: z.guid(),
          storeName: z.string().min(1).max(120),
          canResolveQr: z.boolean(),
          canEarn: z.boolean(),
          canFulfill: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

export const businessOperationContextListResponseSchema = z
  .object({ contexts: z.array(businessOperationContextSchema) })
  .strict();

export type BusinessOperationContextListResponse = z.infer<
  typeof businessOperationContextListResponseSchema
>;

const posMappingExternalReferenceSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));

export const upsertPosStoreMappingRequestSchema = z
  .object({
    tenantId: z.guid(),
    connectionId: z.guid(),
    externalStoreRef: posMappingExternalReferenceSchema,
    storeId: z.guid(),
  })
  .strict();
export const upsertPosMemberMappingRequestSchema = z
  .object({
    tenantId: z.guid(),
    connectionId: z.guid(),
    externalMemberRef: posMappingExternalReferenceSchema,
    membershipId: z.guid(),
  })
  .strict();
export type UpsertPosStoreMappingRequest = z.infer<typeof upsertPosStoreMappingRequestSchema>;
export type UpsertPosMemberMappingRequest = z.infer<typeof upsertPosMemberMappingRequestSchema>;
export const parseUpsertPosStoreMappingRequest = (value: unknown) =>
  upsertPosStoreMappingRequestSchema.parse(value);
export const parseUpsertPosMemberMappingRequest = (value: unknown) =>
  upsertPosMemberMappingRequestSchema.parse(value);

export const posMappingResponseSchema = z
  .object({
    mappingId: z.guid(),
    version: postgresPositiveBigintSchema,
    outcome: z.enum(['CREATED', 'UPDATED', 'REPLAY']),
  })
  .strict();
export type PosMappingResponse = z.infer<typeof posMappingResponseSchema>;

export const businessPosConnectionSchema = z
  .object({
    connectionId: z.guid(),
    providerKey: z.string().min(1).max(80),
    name: z.string().min(1).max(120),
    status: z.enum(['ACTIVE', 'SUSPENDED']),
    secretConfigured: z.boolean(),
    rotationActive: z.boolean(),
    storeMappingCount: postgresNonNegativeBigintSchema,
    memberMappingCount: postgresNonNegativeBigintSchema,
    pendingCount: postgresNonNegativeBigintSchema,
  })
  .strict();
export const businessPosConnectionListSchema = z
  .object({ items: z.array(businessPosConnectionSchema) })
  .strict();
export type BusinessPosConnectionListResponse = z.infer<typeof businessPosConnectionListSchema>;

export const businessPosMappingSchema = z
  .object({
    kind: z.enum(['STORE', 'MEMBER']),
    mappingId: z.guid(),
    externalRef: posMappingExternalReferenceSchema,
    targetId: z.guid(),
    targetName: z.string(),
    targetStatus: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
    version: postgresPositiveBigintSchema,
    updatedAt: isoDateTime(),
  })
  .strict();
export const businessPosDiagnosticSchema = z
  .object({
    inboxId: z.guid(),
    eventType: z.enum(['SaleObserved', 'VisitObserved', 'SaleReversed']),
    externalEventId: posMappingExternalReferenceSchema,
    status: z.enum([
      'RECEIVED',
      'PROCESSING',
      'WAITING_MAPPING',
      'WAITING_RECONCILIATION',
      'PROCESSED',
      'QUARANTINED',
    ]),
    reason: z.string().nullable(),
    externalStoreRef: posMappingExternalReferenceSchema,
    externalMemberRef: posMappingExternalReferenceSchema.nullable(),
    receivedAt: isoDateTime(),
    processedAt: isoDateTime().nullable(),
  })
  .strict();
export const businessPosConnectionDetailSchema = z
  .object({
    mappings: z.array(businessPosMappingSchema),
    diagnostics: z.array(businessPosDiagnosticSchema),
  })
  .strict();
export type BusinessPosConnectionDetailResponse = z.infer<typeof businessPosConnectionDetailSchema>;

/** Canaux exposés par les endpoints de consentement v1 (contrat figé : EMAIL seulement). */
export const consentChannelSchema = z.enum(['EMAIL']);
/** Canaux enregistrés (événements internes) : WALLET passe par son endpoint dédié (FID-88). */
export const recordedConsentChannelSchema = z.enum(['EMAIL', 'WALLET']);
export const consentDecisionValueSchema = z.enum(['GRANTED', 'DENIED']);

export const recordConsentDecisionRequestSchema = z
  .object({
    decision: consentDecisionValueSchema,
    policyVersion: z.string().trim().min(1).max(100),
  })
  .strict();

export type RecordConsentDecisionRequest = z.infer<typeof recordConsentDecisionRequestSchema>;

export function parseRecordConsentDecisionRequest(value: unknown): RecordConsentDecisionRequest {
  return recordConsentDecisionRequestSchema.parse(value);
}

export const currentConsentResponseSchema = z
  .object({
    channel: consentChannelSchema,
    decision: consentDecisionValueSchema,
    policyVersion: z.string().min(1).max(100),
    recordedAt: isoDateTime(),
  })
  .strict();

export type CurrentConsentResponse = z.infer<typeof currentConsentResponseSchema>;

export const currentConsentListResponseSchema = z
  .object({ items: z.array(currentConsentResponseSchema) })
  .strict();

export type CurrentConsentListResponse = z.infer<typeof currentConsentListResponseSchema>;

export const consentPolicyResponseSchema = z
  .object({
    channel: consentChannelSchema,
    version: z.string().min(1).max(100),
    text: z.string().min(1).max(10_000),
  })
  .strict();

export const consentPolicyListResponseSchema = z
  .object({ items: z.array(consentPolicyResponseSchema) })
  .strict();

export type ConsentPolicyListResponse = z.infer<typeof consentPolicyListResponseSchema>;

/** Consentement WALLET du client à un commerce (FID-88, ADR-020 §8), hors canaux v1. */
export const walletConsentResponseSchema = z
  .object({
    decision: consentDecisionValueSchema,
    policyVersion: z.string().min(1).max(100),
    recordedAt: isoDateTime(),
  })
  .strict();
export type WalletConsentResponse = z.infer<typeof walletConsentResponseSchema>;

export const customerExportGrantResponseSchema = z
  .object({
    exportId: z.guid(),
    downloadUrl: z.string().regex(/^\/v1\/me\/exports\/[0-9a-f-]{36}$/iu),
    expiresAt: isoDateTime(),
  })
  .strict();

export type CustomerExportGrantResponse = z.infer<typeof customerExportGrantResponseSchema>;

export const customerExportConsentDecisionSchema = z
  .object({
    decisionId: z.guid(),
    channel: consentChannelSchema,
    decision: consentDecisionValueSchema,
    policyVersion: z.string().min(1).max(100),
    policyText: z.string().min(1).max(10_000),
    source: z.literal('CUSTOMER_APP'),
    sequence: positiveDecimalIntegerSchema,
    recordedAt: isoDateTime(),
  })
  .strict();

export const customerDataExportResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    exportedAt: isoDateTime(),
    customer: customerResponseSchema.extend({ closedAt: isoDateTime().nullable() }).strict(),
    memberships: z.array(
      membershipResponseSchema
        .extend({
          consentHistory: z.array(customerExportConsentDecisionSchema),
          walletConsentHistory: z.array(
            customerExportConsentDecisionSchema.omit({ channel: true }),
          ),
        })
        .strict(),
    ),
  })
  .strict();

export type CustomerDataExportResponse = z.infer<typeof customerDataExportResponseSchema>;

export const customerLifecycleResponseSchema = z.object({ status: z.literal('CLOSED') }).strict();
export type CustomerLifecycleResponse = z.infer<typeof customerLifecycleResponseSchema>;

export const programModeSchema = z.enum(['POINTS', 'VISITS']);
export const programVersionStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']);
export const earningRuleTriggerSchema = z.literal('QUALIFYING_ACTIVITY');
export const fixedPointsRuleConfigSchema = z
  .object({ type: z.literal('FIXED_POINTS'), units: z.number().int().min(1).max(1_000_000) })
  .strict();
export const fixedVisitRuleConfigSchema = z.object({ type: z.literal('FIXED_VISIT') }).strict();
export const earningRuleConfigSchema = z.discriminatedUnion('type', [
  fixedPointsRuleConfigSchema,
  fixedVisitRuleConfigSchema,
]);
export const expirationPolicySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NEVER') }).strict(),
  z
    .object({
      kind: z.literal('AFTER_DAYS'),
      days: z.number().int().min(1).max(36_500),
    })
    .strict(),
]);
export type ExpirationPolicy = z.infer<typeof expirationPolicySchema>;

export const createLoyaltyProgramRequestSchema = z
  .object({ name: z.string().trim().min(1).max(120) })
  .strict();
export type CreateLoyaltyProgramRequest = z.infer<typeof createLoyaltyProgramRequestSchema>;

export const createProgramDraftRequestSchema = z
  .object({
    mode: programModeSchema,
    timezone: timezoneSchema,
    effectiveFrom: isoDateTime(),
    expirationPolicy: expirationPolicySchema.optional(),
  })
  .strict();
export type CreateProgramDraftRequest = z.infer<typeof createProgramDraftRequestSchema>;

export const updateProgramDraftRequestSchema = createProgramDraftRequestSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'At least one DRAFT field is required.');
export type UpdateProgramDraftRequest = z.infer<typeof updateProgramDraftRequestSchema>;

export const earningRuleInputSchema = z
  .object({
    priority: z.number().int().min(1).max(10_000),
    trigger: earningRuleTriggerSchema,
    config: earningRuleConfigSchema,
  })
  .strict();

export const replaceProgramRulesRequestSchema = z
  .object({ rules: z.array(earningRuleInputSchema).max(100) })
  .strict()
  .superRefine(({ rules }, context) => {
    const priorities = new Set<number>();
    rules.forEach((rule, index) => {
      if (priorities.has(rule.priority)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Rule priorities must be unique.',
          path: ['rules', index, 'priority'],
        });
      }
      priorities.add(rule.priority);
    });
  });
export type ReplaceProgramRulesRequest = z.infer<typeof replaceProgramRulesRequestSchema>;

export const updateProgramDraftConfigurationRequestSchema = z
  .object({
    mode: programModeSchema,
    timezone: timezoneSchema,
    effectiveFrom: isoDateTime(),
    expirationPolicy: expirationPolicySchema.optional(),
    rules: z.array(earningRuleInputSchema).max(100),
  })
  .strict();
export type UpdateProgramDraftConfigurationRequest = z.infer<
  typeof updateProgramDraftConfigurationRequestSchema
>;

export const loyaltyProgramResponseSchema = z
  .object({
    id: z.guid(),
    name: z.string(),
    status: z.enum(['ACTIVE', 'RETIRED']),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .strict();
export type LoyaltyProgramResponse = z.infer<typeof loyaltyProgramResponseSchema>;

export const earningRuleResponseSchema = earningRuleInputSchema
  .extend({
    id: z.guid(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .strict();
export type EarningRuleResponse = z.infer<typeof earningRuleResponseSchema>;

export const programVersionResponseSchema = z
  .object({
    id: z.guid(),
    programId: z.guid(),
    version: z.number().int().positive(),
    mode: programModeSchema,
    status: programVersionStatusSchema,
    timezone: timezoneSchema,
    effectiveFrom: isoDateTime(),
    expiresAfterDays: z.null(),
    expirationPolicy: expirationPolicySchema.optional(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    publishedAt: isoDateTime().nullable(),
    retiredAt: isoDateTime().nullable(),
    rules: z.array(earningRuleResponseSchema),
  })
  .strict();
export type ProgramVersionResponse = z.infer<typeof programVersionResponseSchema>;

export const programVersionListResponseSchema = z
  .object({ items: z.array(programVersionResponseSchema) })
  .strict();
export type ProgramVersionListResponse = z.infer<typeof programVersionListResponseSchema>;

export const programPreviewResponseSchema = z
  .object({
    mode: programModeSchema,
    units: z.number().int().nonnegative(),
    explanations: z.array(
      z
        .object({
          ruleId: z.guid(),
          priority: z.number().int().positive(),
          type: z.enum(['FIXED_POINTS', 'FIXED_VISIT']),
          applied: z.literal(true),
          units: z.number().int().positive(),
        })
        .strict(),
    ),
  })
  .strict();
export type ProgramPreviewResponse = z.infer<typeof programPreviewResponseSchema>;

export const tierRewardGrantBenefitSchema = z
  .object({
    type: z.literal('REWARD_GRANT'),
    rewardVersionId: z.guid(),
    expiresAfterDays: z.number().int().min(1).max(36_500).nullable(),
  })
  .strict();
export const tierDefinitionInputSchema = z
  .object({
    rank: z.number().int().min(1).max(2_147_483_647),
    name: z.string().trim().min(1).max(120),
    threshold: postgresNonNegativeBigintSchema,
    windowDays: z.literal(365),
    benefits: z.array(tierRewardGrantBenefitSchema).max(20),
  })
  .strict();
export const replaceTierDefinitionsRequestSchema = z
  .object({ tiers: z.array(tierDefinitionInputSchema).max(50) })
  .strict()
  .superRefine(({ tiers }, context) => {
    let previous: bigint | null = null;
    const ranks = new Set<number>();
    [...tiers]
      .sort((a, b) => a.rank - b.rank)
      .forEach((tier, index) => {
        const threshold = BigInt(tier.threshold);
        if (ranks.has(tier.rank) || (previous !== null && threshold <= previous)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Ranks must be unique and thresholds strictly increasing.',
            path: ['tiers', index],
          });
        }
        ranks.add(tier.rank);
        previous = threshold;
      });
  });
export type ReplaceTierDefinitionsRequest = z.infer<typeof replaceTierDefinitionsRequestSchema>;
export const tierDefinitionResponseSchema = tierDefinitionInputSchema.extend({
  id: z.guid(),
  programVersionId: z.guid(),
});
export const tierDefinitionListResponseSchema = z
  .object({ items: z.array(tierDefinitionResponseSchema) })
  .strict();
export type TierDefinitionListResponse = z.infer<typeof tierDefinitionListResponseSchema>;
export const tierAssignmentResponseSchema = z
  .object({
    id: z.guid(),
    programVersionId: z.guid(),
    tierDefinitionId: z.guid(),
    tierName: z.string().trim().min(1).max(120),
    startsAt: isoDateTime(),
    endsAt: isoDateTime().nullable(),
    qualifyingUnits: nonNegativeDecimalIntegerSchema,
  })
  .strict();
export const membershipTierResponseSchema = z
  .object({
    membershipId: z.guid(),
    programId: z.guid(),
    programVersionId: z.guid(),
    qualifyingUnits: nonNegativeDecimalIntegerSchema,
    windowDays: z.literal(365),
    current: tierDefinitionResponseSchema.nullable(),
    next: tierDefinitionResponseSchema.nullable(),
    unitsToNext: nonNegativeDecimalIntegerSchema.nullable(),
    history: z.array(tierAssignmentResponseSchema),
  })
  .strict();
export type MembershipTierResponse = z.infer<typeof membershipTierResponseSchema>;

export const challengeMetricSchema = z.enum(['ACTIVITY_COUNT', 'EARNED_UNITS']);
const challengeDefinitionFieldsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    metric: challengeMetricSchema,
    target: postgresPositiveBigintSchema,
    startsAt: isoDateTime(),
    endsAt: isoDateTime(),
    bonusUnits: postgresNonNegativeBigintSchema,
    rewardVersionId: z.guid().nullable(),
    rewardExpiresAfterDays: z.number().int().min(1).max(36_500).nullable(),
  })
  .strict();
export const challengeDefinitionInputSchema = challengeDefinitionFieldsSchema.superRefine(
  (value, context) => {
    if (new Date(value.startsAt).getTime() >= new Date(value.endsAt).getTime()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endsAt'],
        message: 'endsAt must be strictly after startsAt.',
      });
    }
    if (value.rewardVersionId === null && value.rewardExpiresAfterDays !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rewardExpiresAfterDays'],
        message: 'Reward expiration requires a RewardVersion.',
      });
    }
  },
);
export const replaceChallengeDefinitionsRequestSchema = z
  .object({ challenges: z.array(challengeDefinitionInputSchema).max(100) })
  .strict();
export type ReplaceChallengeDefinitionsRequest = z.infer<
  typeof replaceChallengeDefinitionsRequestSchema
>;
export const challengeDefinitionResponseSchema = challengeDefinitionFieldsSchema.extend({
  id: z.guid(),
  programVersionId: z.guid(),
});
export const challengeDefinitionListResponseSchema = z
  .object({ items: z.array(challengeDefinitionResponseSchema) })
  .strict();
export type ChallengeDefinitionListResponse = z.infer<typeof challengeDefinitionListResponseSchema>;
export const membershipChallengeResponseSchema = challengeDefinitionResponseSchema.extend({
  state: z.enum(['UPCOMING', 'ACTIVE', 'ENDED']),
  progress: nonNegativeDecimalIntegerSchema,
  completedAt: isoDateTime().nullable(),
  disqualifiedAt: isoDateTime().nullable(),
  rewardRevoked: z.boolean(),
});
export const membershipChallengeListResponseSchema = z
  .object({
    membershipId: z.guid(),
    programVersionId: z.guid(),
    items: z.array(membershipChallengeResponseSchema),
  })
  .strict();
export type MembershipChallengeListResponse = z.infer<typeof membershipChallengeListResponseSchema>;

export function parseReplaceChallengeDefinitionsRequest(
  value: unknown,
): ReplaceChallengeDefinitionsRequest {
  return replaceChallengeDefinitionsRequestSchema.parse(value);
}

export const streakPeriodicitySchema = z.enum(['DAILY', 'WEEKLY']);
const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const streakRuleFieldsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    period: streakPeriodicitySchema,
    timezone: z.string().trim().min(1).max(100),
    targetPeriods: z.number().int().min(1).max(2_147_483_647),
    bonusUnits: postgresNonNegativeBigintSchema,
  })
  .strict();
export const streakRuleInputSchema = streakRuleFieldsSchema;
export const replaceStreakRulesRequestSchema = z
  .object({ rules: z.array(streakRuleInputSchema).max(100) })
  .strict();
export type ReplaceStreakRulesRequest = z.infer<typeof replaceStreakRulesRequestSchema>;
export const streakRuleResponseSchema = streakRuleFieldsSchema.extend({
  id: z.guid(),
  programVersionId: z.guid(),
});
export const streakRuleListResponseSchema = z
  .object({ items: z.array(streakRuleResponseSchema) })
  .strict();
export type StreakRuleListResponse = z.infer<typeof streakRuleListResponseSchema>;
export const streakPeriodHistorySchema = z
  .object({
    periodStartLocal: localDateSchema,
    startsAt: isoDateTime(),
    endsAt: isoDateTime(),
    success: z.boolean(),
    consecutiveSuccesses: z.number().int().nonnegative(),
    seriesStartedOn: localDateSchema.nullable(),
    firstSucceededAt: isoDateTime().nullable(),
    invalidatedAt: isoDateTime().nullable(),
  })
  .strict();
export const streakLateReviewSchema = z
  .object({
    id: z.guid(),
    activityId: z.guid(),
    periodStartLocal: localDateSchema,
    periodEndsAt: isoDateTime(),
    receivedAt: isoDateTime(),
    status: z.literal('PENDING'),
  })
  .strict();
export const historicalStreakLateReviewSchema = streakLateReviewSchema.extend({
  streakRuleId: z.guid(),
  programVersionId: z.guid(),
});
export const membershipStreakResponseSchema = streakRuleResponseSchema.extend({
  currentPeriodStartLocal: localDateSchema,
  currentPeriodStartsAt: isoDateTime(),
  currentPeriodEndsAt: isoDateTime(),
  currentPeriodSuccess: z.boolean(),
  consecutiveSuccesses: z.number().int().nonnegative(),
  longestStreak: z.number().int().nonnegative(),
  seriesStartedOn: localDateSchema.nullable(),
  lastBreakPeriodStartLocal: localDateSchema.nullable(),
  pendingReviewCount: z.number().int().nonnegative(),
  history: z.array(streakPeriodHistorySchema).max(50),
  lateReviews: z.array(streakLateReviewSchema).max(20),
});
export const membershipStreakListResponseSchema = z
  .object({
    membershipId: z.guid(),
    programVersionId: z.guid(),
    historicalPendingReviewCount: z.number().int().nonnegative(),
    historicalLateReviews: z.array(historicalStreakLateReviewSchema).max(20),
    items: z.array(membershipStreakResponseSchema),
  })
  .strict();
export type MembershipStreakListResponse = z.infer<typeof membershipStreakListResponseSchema>;

export function parseReplaceStreakRulesRequest(value: unknown): ReplaceStreakRulesRequest {
  return replaceStreakRulesRequestSchema.parse(value);
}

export const engagementSimulationRequestSchema = z
  .object({
    tier: z.object({ qualifyingUnits: postgresNonNegativeBigintSchema }).strict().optional(),
    challenge: z
      .object({
        challengeDefinitionId: z.guid(),
        occurredAt: isoDateTime(),
        activityCount: postgresNonNegativeBigintSchema,
        earnedUnits: postgresNonNegativeBigintSchema,
      })
      .strict()
      .optional(),
    streak: z
      .object({
        streakRuleId: z.guid(),
        periods: z
          .array(z.object({ periodStartLocal: localDateSchema, success: z.boolean() }).strict())
          .max(366),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((value) => value.tier || value.challenge || value.streak, {
    message: 'At least one engagement simulation hypothesis is required.',
  });
export type EngagementSimulationRequest = z.infer<typeof engagementSimulationRequestSchema>;

const simulationNarrativeSchema = z
  .object({
    assumptions: z.array(z.string()),
    explanations: z.array(z.string()),
  })
  .strict();

export const engagementSimulationResponseSchema = z
  .object({
    programVersionId: z.guid(),
    assumptions: z.array(z.string()),
    tier: simulationNarrativeSchema
      .extend({
        qualifyingUnits: postgresNonNegativeBigintSchema,
        current: tierDefinitionResponseSchema.nullable(),
        next: tierDefinitionResponseSchema.nullable(),
        unitsToNext: postgresNonNegativeBigintSchema.nullable(),
      })
      .nullable(),
    challenge: simulationNarrativeSchema
      .extend({
        challengeDefinitionId: z.guid(),
        state: z.enum(['UPCOMING', 'ACTIVE', 'ENDED']),
        metric: challengeMetricSchema,
        hypotheticalQuantity: postgresNonNegativeBigintSchema,
        progress: postgresNonNegativeBigintSchema,
        completed: z.boolean(),
        wouldGrantBonus: z.boolean(),
      })
      .nullable(),
    streak: simulationNarrativeSchema
      .extend({
        streakRuleId: z.guid(),
        period: streakPeriodicitySchema,
        consecutiveSuccesses: z.number().int().nonnegative(),
        longestStreak: z.number().int().nonnegative(),
        targetReached: z.boolean(),
        targetReachedOn: localDateSchema.nullable(),
        lastBreakPeriodStartLocal: localDateSchema.nullable(),
        wouldGrantBonus: z.boolean(),
      })
      .nullable(),
  })
  .strict();
export type EngagementSimulationResponse = z.infer<typeof engagementSimulationResponseSchema>;

export function parseEngagementSimulationRequest(value: unknown): EngagementSimulationRequest {
  return engagementSimulationRequestSchema.parse(value);
}

export function parseReplaceTierDefinitionsRequest(value: unknown): ReplaceTierDefinitionsRequest {
  return replaceTierDefinitionsRequestSchema.parse(value);
}

export const rewardConditionsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ALWAYS') }).strict(),
  z.object({ kind: z.literal('TERMS'), summary: z.string().trim().min(1).max(500) }).strict(),
]);
export const rewardStockModeSchema = z.enum(['BOUNDED', 'UNLIMITED']);
export const rewardVersionStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'RETIRED']);

const rewardVersionFieldsSchema = z
  .object({
    unit: programModeSchema,
    description: z.string().trim().min(1).max(1_000),
    costUnits: postgresNonNegativeBigintSchema,
    conditions: rewardConditionsSchema,
  })
  .strict();

export const createRewardRequestSchema = rewardVersionFieldsSchema
  .extend({
    programId: z.guid(),
    name: z.string().trim().min(1).max(120),
  })
  .strict();
export type CreateRewardRequest = z.infer<typeof createRewardRequestSchema>;

export const createRewardVersionRequestSchema = rewardVersionFieldsSchema;
export type CreateRewardVersionRequest = z.infer<typeof createRewardVersionRequestSchema>;

export const updateRewardVersionRequestSchema = rewardVersionFieldsSchema
  .omit({ unit: true })
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    'At least one reward version field is required.',
  );
export type UpdateRewardVersionRequest = z.infer<typeof updateRewardVersionRequestSchema>;

export const updateRewardStockRequestSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('BOUNDED'),
      remainingQuantity: postgresNonNegativeBigintSchema,
      reason: z.string().trim().min(1).max(500).nullable().optional(),
    })
    .strict(),
  z
    .object({
      mode: z.literal('UNLIMITED'),
      reason: z.string().trim().min(1).max(500).nullable().optional(),
    })
    .strict(),
]);
export type UpdateRewardStockRequest = z.infer<typeof updateRewardStockRequestSchema>;

export const rewardListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(25),
    cursor: z.string().min(1).max(500).optional(),
  })
  .strict();
export type RewardListQuery = z.infer<typeof rewardListQuerySchema>;

export const rewardVersionResponseSchema = z
  .object({
    id: z.guid(),
    version: z.number().int().positive(),
    unit: programModeSchema,
    status: rewardVersionStatusSchema,
    description: z.string(),
    costUnits: postgresNonNegativeBigintSchema,
    conditions: rewardConditionsSchema,
    revision: positiveDecimalIntegerSchema,
    validFrom: isoDateTime(),
    validTo: isoDateTime().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    publishedAt: isoDateTime().nullable(),
    retiredAt: isoDateTime().nullable(),
  })
  .strict();
export type RewardVersionResponse = z.infer<typeof rewardVersionResponseSchema>;

export const rewardStockResponseSchema = z
  .object({
    id: z.guid(),
    storeId: z.guid(),
    mode: rewardStockModeSchema,
    remainingQuantity: postgresNonNegativeBigintSchema.nullable(),
    reservedQuantity: postgresNonNegativeBigintSchema,
    availableQuantity: postgresNonNegativeBigintSchema.nullable(),
    revision: positiveDecimalIntegerSchema,
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .strict();
export type RewardStockResponse = z.infer<typeof rewardStockResponseSchema>;

export const businessRewardResponseSchema = z
  .object({
    id: z.guid(),
    programId: z.guid(),
    name: z.string(),
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    revision: positiveDecimalIntegerSchema,
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    archivedAt: isoDateTime().nullable(),
    versions: z.array(rewardVersionResponseSchema),
    stocks: z.array(rewardStockResponseSchema),
  })
  .strict();
export type BusinessRewardResponse = z.infer<typeof businessRewardResponseSchema>;

export const businessRewardListResponseSchema = z
  .object({ items: z.array(businessRewardResponseSchema), nextCursor: z.string().nullable() })
  .strict();
export type BusinessRewardListResponse = z.infer<typeof businessRewardListResponseSchema>;

export const businessRewardOptionsResponseSchema = z
  .object({
    programs: z.array(
      z.object({ id: z.guid(), name: z.string(), unit: programModeSchema }).strict(),
    ),
    stores: z.array(z.object({ id: z.guid(), name: z.string() }).strict()),
  })
  .strict();
export type BusinessRewardOptionsResponse = z.infer<typeof businessRewardOptionsResponseSchema>;

export const customerRewardStockResponseSchema = z
  .object({
    storeId: z.guid(),
    storeName: z.string(),
    mode: rewardStockModeSchema,
    remainingQuantity: postgresNonNegativeBigintSchema.nullable(),
    reservedQuantity: postgresNonNegativeBigintSchema,
    availableQuantity: postgresNonNegativeBigintSchema.nullable(),
    exhausted: z.boolean(),
  })
  .strict();

export const customerRewardResponseSchema = z
  .object({
    rewardId: z.guid(),
    rewardVersionId: z.guid(),
    name: z.string(),
    description: z.string(),
    version: z.number().int().positive(),
    unit: programModeSchema,
    costUnits: postgresNonNegativeBigintSchema,
    conditions: rewardConditionsSchema,
    insufficientUnits: z.boolean(),
    stores: z.array(customerRewardStockResponseSchema),
  })
  .strict();

export const customerRewardListResponseSchema = z
  .object({ items: z.array(customerRewardResponseSchema), nextCursor: z.string().nullable() })
  .strict();
export type CustomerRewardListResponse = z.infer<typeof customerRewardListResponseSchema>;

export const rewardGrantValiditySchema = z.enum(['NOT_YET_VALID', 'VALID', 'EXPIRED']);

export const customerRewardGrantResponseSchema = z
  .object({
    grantId: z.guid(),
    rewardId: z.guid(),
    rewardVersionId: z.guid(),
    rewardVersion: z.number().int().positive(),
    name: z.string(),
    description: z.string(),
    unit: programModeSchema,
    costUnits: postgresNonNegativeBigintSchema,
    conditions: rewardConditionsSchema,
    grantedAt: isoDateTime(),
    expiresAt: isoDateTime().nullable(),
    validity: rewardGrantValiditySchema,
    revoked: z.boolean().optional(),
    consumed: z.boolean().optional(),
  })
  .strict();
export type CustomerRewardGrantResponse = z.infer<typeof customerRewardGrantResponseSchema>;

export const customerRewardGrantListResponseSchema = z
  .object({ items: z.array(customerRewardGrantResponseSchema), nextCursor: z.string().nullable() })
  .strict();
export type CustomerRewardGrantListResponse = z.infer<typeof customerRewardGrantListResponseSchema>;

export const createRedemptionRequestSchema = z
  .object({
    rewardVersionId: z.guid(),
    storeId: z.guid(),
    grantId: z.guid().nullable().optional(),
    intentKey: z.guid(),
  })
  .strict();
export type CreateRedemptionRequest = z.infer<typeof createRedemptionRequestSchema>;

export const fulfillRedemptionRequestSchema = z
  .object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{32}$/u) })
  .strict();
export type FulfillRedemptionRequest = z.infer<typeof fulfillRedemptionRequestSchema>;

/** Retrait en caisse avec la carte Wallet et le code de retrait (FID-85, ADR-018 proposé). */
export const counterRedemptionRequestSchema = z
  .object({
    resolutionId: z.guid(),
    withdrawalCode: z.string().regex(/^[0-9]{4}$/u),
  })
  .strict();
export type CounterRedemptionRequest = z.infer<typeof counterRedemptionRequestSchema>;

export function parseCounterRedemptionRequest(value: unknown): CounterRedemptionRequest {
  return counterRedemptionRequestSchema.parse(value);
}

/** Tableau de bord des résultats (FID-87, ADR-019). Jours locaux AAAA-MM-JJ inclus. */
export const businessResultsQuerySchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
    storeId: z.guid().optional(),
  })
  .strict();
export type BusinessResultsQuery = z.infer<typeof businessResultsQuerySchema>;

export function parseBusinessResultsQuery(value: unknown): BusinessResultsQuery {
  return businessResultsQuerySchema.parse(value);
}

const resultsCount = z.number().int().nonnegative();

export const businessResultsResponseSchema = z
  .object({
    tenantId: z.guid(),
    storeId: z.guid().nullable(),
    from: z.string(),
    to: z.string(),
    timezone: z.string(),
    visits: resultsCount,
    activeMembers: resultsCount,
    returningMembers: resultsCount,
    returnRate: z.number().min(0).max(1).nullable(),
    newMembers: resultsCount,
    rewardsFulfilled: resultsCount,
    daily: z.array(
      z.object({ day: z.string(), visits: resultsCount, activeMembers: resultsCount }).strict(),
    ),
    asOf: isoDateTime(),
  })
  .strict();
export type BusinessResultsResponse = z.infer<typeof businessResultsResponseSchema>;

const measuredRate = z.number().min(0).max(1).nullable();

/** Retour à 30 jours et comparaison des magasins (FID-61, ADR-019 §6). */
export const businessAnalyticsResponseSchema = z
  .object({
    tenantId: z.guid(),
    storeId: z.guid().nullable(),
    from: z.string(),
    to: z.string(),
    returnCohort: z
      .object({
        from: z.string(),
        to: z.string(),
        windowDays: z.number().int().positive(),
        members: resultsCount,
        returned: resultsCount,
        rate: measuredRate,
      })
      .strict(),
    stores: z.array(
      z
        .object({
          storeId: z.guid(),
          name: z.string(),
          visits: resultsCount,
          activeMembers: resultsCount,
          returningMembers: resultsCount,
          returnRate: measuredRate,
          newMembers: resultsCount,
          rewardsFulfilled: resultsCount,
        })
        .strict(),
    ),
    asOf: isoDateTime(),
  })
  .strict();
export type BusinessAnalyticsResponse = z.infer<typeof businessAnalyticsResponseSchema>;

/** Relances Wallet automatiques (FID-88, ADR-020). */
export const walletReminderSettingsSchema = z
  .object({
    welcomeEnabled: z.boolean(),
    rewardReadyEnabled: z.boolean(),
    winbackEnabled: z.boolean(),
    winbackDays: z.number().int().min(14).max(180),
    birthdayEnabled: z.boolean(),
  })
  .strict();
/** Corps du PUT : birthdayEnabled facultatif (absent = inchangé), contrat v1 compatible. */
export const walletReminderSettingsUpdateSchema = walletReminderSettingsSchema.extend({
  birthdayEnabled: z.boolean().optional(),
});
export type WalletReminderSettingsRequest = z.infer<typeof walletReminderSettingsUpdateSchema>;

export function parseWalletReminderSettingsRequest(value: unknown): WalletReminderSettingsRequest {
  return walletReminderSettingsUpdateSchema.parse(value);
}

const walletReminderPreviewSchema = z.object({ header: z.string(), body: z.string() }).strict();

export const walletRemindersResponseSchema = z
  .object({
    tenantId: z.guid(),
    settings: walletReminderSettingsSchema,
    previews: z.array(
      z
        .object({
          kind: z.enum(['WELCOME', 'REWARD_READY', 'WINBACK']),
          header: z.string(),
          body: z.string(),
        })
        .strict(),
    ),
    birthdayPreview: walletReminderPreviewSchema,
    sentLast30Days: z
      .object({
        welcome: resultsCount,
        rewardReady: resultsCount,
        winback: resultsCount,
        birthday: resultsCount,
      })
      .strict(),
  })
  .strict();
export type WalletRemindersResponse = z.infer<typeof walletRemindersResponseSchema>;

/** Message du commerçant sur la carte Wallet (FID-89, ADR-021). */
export const walletMerchantMessageRequestSchema = z
  .object({
    header: z.string().min(1).max(40),
    body: z.string().min(1).max(200),
  })
  .strict();
export type WalletMerchantMessageRequest = z.infer<typeof walletMerchantMessageRequestSchema>;

export function parseWalletMerchantMessageRequest(value: unknown): WalletMerchantMessageRequest {
  return walletMerchantMessageRequestSchema.parse(value);
}

export const walletMerchantMessagesResponseSchema = z
  .object({
    tenantId: z.guid(),
    audience: resultsCount,
    nextAllowedAt: isoDateTime().nullable(),
    items: z.array(
      z
        .object({
          id: z.guid(),
          header: z.string(),
          body: z.string(),
          createdAt: isoDateTime(),
          recipients: resultsCount,
          delivered: resultsCount,
        })
        .strict(),
    ),
  })
  .strict();
export type WalletMerchantMessagesResponse = z.infer<typeof walletMerchantMessagesResponseSchema>;

/** Date d'anniversaire du client pour un commerce (FID-88 étape 2, ADR-020 §8). */
export const membershipBirthdaySchema = z
  .object({
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
  })
  .strict();
export type MembershipBirthdayRequest = z.infer<typeof membershipBirthdaySchema>;
export type MembershipBirthdayResponse = MembershipBirthdayRequest;

export function parseMembershipBirthdayRequest(value: unknown): MembershipBirthdayRequest {
  return membershipBirthdaySchema.parse(value);
}

export const redemptionStatusSchema = z.enum(['RESERVED', 'CANCELLED', 'EXPIRED', 'FULFILLED']);
export const legacyRedemptionStatusSchema = z.enum(['RESERVED', 'CANCELLED', 'EXPIRED']);
export const customerRedemptionResponseSchema = z
  .object({
    redemptionId: z.guid(),
    intentKey: z.guid(),
    rewardId: z.guid(),
    rewardVersionId: z.guid(),
    rewardVersion: z.number().int().positive(),
    rewardName: z.string(),
    description: z.string(),
    conditions: rewardConditionsSchema,
    storeId: z.guid(),
    storeName: z.string(),
    grantId: z.guid().nullable(),
    unit: programModeSchema,
    costUnits: postgresNonNegativeBigintSchema,
    status: legacyRedemptionStatusSchema,
    redemptionState: redemptionStatusSchema.optional(),
    reservedAt: isoDateTime(),
    expiresAt: isoDateTime(),
    cancelledAt: isoDateTime().nullable(),
    expiredAt: isoDateTime().nullable(),
    fulfilledAt: isoDateTime().nullable().optional(),
    fulfillmentNonce: z
      .string()
      .regex(/^[A-Za-z0-9_-]{32}$/u)
      .nullable()
      .optional(),
    revision: positiveDecimalIntegerSchema,
  })
  .strict();
export type CustomerRedemptionResponse = z.infer<typeof customerRedemptionResponseSchema>;

export const customerRedemptionListResponseSchema = z
  .object({ items: z.array(customerRedemptionResponseSchema), nextCursor: z.string().nullable() })
  .strict();
export type CustomerRedemptionListResponse = z.infer<typeof customerRedemptionListResponseSchema>;

export const redemptionListQuerySchema = rewardListQuerySchema;
export function parseCreateRedemptionRequest(value: unknown): CreateRedemptionRequest {
  return createRedemptionRequestSchema.parse(value);
}
export function parseFulfillRedemptionRequest(value: unknown): FulfillRedemptionRequest {
  return fulfillRedemptionRequestSchema.parse(value);
}
export function parseRedemptionListQuery(value: unknown): RewardListQuery {
  return redemptionListQuerySchema.parse(value);
}

export function parseCreateRewardRequest(value: unknown): CreateRewardRequest {
  return createRewardRequestSchema.parse(value);
}

export function parseCreateRewardVersionRequest(value: unknown): CreateRewardVersionRequest {
  return createRewardVersionRequestSchema.parse(value);
}

export function parseUpdateRewardVersionRequest(value: unknown): UpdateRewardVersionRequest {
  return updateRewardVersionRequestSchema.parse(value);
}

export function parseUpdateRewardStockRequest(value: unknown): UpdateRewardStockRequest {
  return updateRewardStockRequestSchema.parse(value);
}

export function parseRewardListQuery(value: unknown): RewardListQuery {
  return rewardListQuerySchema.parse(value);
}

export const parseRewardGrantListQuery = parseRewardListQuery;

const activitySourceRefSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));

export const staffVisitActivityRequestSchema = z
  .object({
    source: z.literal('STAFF'),
    kind: z.literal('VISIT'),
    sourceRef: activitySourceRefSchema,
    membershipId: z.guid(),
    storeId: z.guid(),
    occurredAt: isoDateTime(),
  })
  .strict();

export const posPurchaseActivityRequestSchema = z
  .object({
    source: z.literal('POS'),
    kind: z.literal('PURCHASE'),
    sourceRef: activitySourceRefSchema,
    membershipId: z.guid(),
    storeId: z.guid(),
    occurredAt: isoDateTime(),
    observedMinor: postgresPositiveBigintSchema,
    currency: iso4217CurrencySchema,
  })
  .strict();

export const posVisitActivityRequestSchema = z
  .object({
    source: z.literal('POS'),
    kind: z.literal('VISIT'),
    sourceRef: activitySourceRefSchema,
    membershipId: z.guid(),
    storeId: z.guid(),
    occurredAt: isoDateTime(),
  })
  .strict();

export const recordActivityRequestSchema = z.union([
  staffVisitActivityRequestSchema,
  posPurchaseActivityRequestSchema,
  posVisitActivityRequestSchema,
]);
export type RecordActivityRequest = z.infer<typeof recordActivityRequestSchema>;

export const activityResponseSchema = z
  .object({
    activityId: z.guid(),
    status: z.literal('ACCEPTED'),
    programVersionId: z.guid(),
    programVersion: z.number().int().positive(),
    unit: programModeSchema,
    earnedQuantity: positiveDecimalIntegerSchema,
    accountId: z.guid(),
    ledgerEntryId: z.guid(),
    balance: decimalIntegerSchema,
    occurredAt: isoDateTime(),
    /** Récompense atteinte après ce passage (FID-99) ; absente si aucune ou si sa lecture échoue. */
    rewardReady: z
      .object({ name: z.string().min(1).max(120), costUnits: positiveDecimalIntegerSchema })
      .strict()
      .optional(),
  })
  .strict();
export type ActivityResponse = z.infer<typeof activityResponseSchema>;

export function parseRecordActivityRequest(value: unknown): RecordActivityRequest {
  return recordActivityRequestSchema.parse(value);
}

const adjustmentTextSchema = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));

export const loyaltyAdjustmentRequestSchema = z
  .object({
    activityId: z.guid(),
    kind: z.enum(['RETURN', 'CORRECTION']),
    sourceRef: adjustmentTextSchema(200),
    quantity: postgresPositiveBigintSchema,
    reason: adjustmentTextSchema(500),
  })
  .strict();
export type LoyaltyAdjustmentRequest = z.infer<typeof loyaltyAdjustmentRequestSchema>;

export const loyaltyAdjustmentResponseSchema = z
  .object({
    adjustmentId: z.guid(),
    activityId: z.guid(),
    kind: z.enum(['RETURN', 'CORRECTION']),
    unit: programModeSchema,
    quantity: positiveDecimalIntegerSchema,
    ledgerEntryId: z.guid(),
    balance: decimalIntegerSchema,
    available: nonNegativeDecimalIntegerSchema,
    debt: nonNegativeDecimalIntegerSchema,
  })
  .strict();
export type LoyaltyAdjustmentResponse = z.infer<typeof loyaltyAdjustmentResponseSchema>;

export const correctableActivityListSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            activityId: z.guid(),
            kind: z.enum(['VISIT', 'PURCHASE']),
            source: z.enum(['STAFF', 'POS']),
            storeId: z.guid(),
            storeName: z.string(),
            occurredAt: z.iso.datetime(),
            unit: programModeSchema,
            earnedQuantity: positiveDecimalIntegerSchema,
            remainingQuantity: nonNegativeDecimalIntegerSchema,
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type CorrectableActivityList = z.infer<typeof correctableActivityListSchema>;

export function parseLoyaltyAdjustmentRequest(value: unknown): LoyaltyAdjustmentRequest {
  return loyaltyAdjustmentRequestSchema.parse(value);
}

export function parseCreateLoyaltyProgramRequest(value: unknown): CreateLoyaltyProgramRequest {
  return createLoyaltyProgramRequestSchema.parse(value);
}

export function parseCreateProgramDraftRequest(value: unknown): CreateProgramDraftRequest {
  return createProgramDraftRequestSchema.parse(value);
}

export function parseUpdateProgramDraftRequest(value: unknown): UpdateProgramDraftRequest {
  return updateProgramDraftRequestSchema.parse(value);
}

export function parseReplaceProgramRulesRequest(value: unknown): ReplaceProgramRulesRequest {
  return replaceProgramRulesRequestSchema.parse(value);
}

export function parseUpdateProgramDraftConfigurationRequest(
  value: unknown,
): UpdateProgramDraftConfigurationRequest {
  return updateProgramDraftConfigurationRequestSchema.parse(value);
}

export const apiErrorCodeValues = [
  'CAMPAIGN_INVALID',
  'CAMPAIGN_NOT_FOUND',
  'CAMPAIGN_ACCESS_DENIED',
  'CAMPAIGN_VERSION_CONFLICT',
  'CAMPAIGN_SOURCE_CHANGED',
  'CAMPAIGN_STATE_CONFLICT',
  'CAMPAIGN_AUDIENCE_LIMIT',
  'CAMPAIGN_UNAVAILABLE',

  'ADJUSTMENT_ACTIVITY_NOT_FOUND',
  'ADJUSTMENT_INVALID',
  'ADJUSTMENT_SOURCE_CONFLICT',
  'CHALLENGE_INVALID',
  'CHALLENGE_MEMBERSHIP_NOT_ELIGIBLE',
  'CHALLENGE_MEMBERSHIP_NOT_FOUND',
  'CHALLENGE_PROGRAM_UNAVAILABLE',
  'CHALLENGE_VERSION_IMMUTABLE',
  'ACTIVITY_INVALID',
  'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE',
  'ACTIVITY_SOURCE_CONFLICT',
  'ACTIVITY_VISIT_TOO_SOON',
  'AUTHENTICATION_REQUIRED',
  'CONSENT_INVALID',
  'CONSENT_MEMBERSHIP_CLOSED',
  'CONSENT_NOT_FOUND',
  'CONSENT_POLICY_VERSION_MISMATCH',
  'CUSTOMER_CLOSED',
  'CUSTOMER_ERASURE_INVALID',
  'CUSTOMER_EXPORT_INVALID',
  'CUSTOMER_EXPORT_UNAVAILABLE',
  'CUSTOMER_LOYALTY_INVALID',
  'CUSTOMER_LOYALTY_NOT_FOUND',
  'CUSTOMER_LOYALTY_PROGRAM_UNAVAILABLE',
  'ENGAGEMENT_SIMULATION_INVALID',
  'ENGAGEMENT_SIMULATION_NOT_DRAFT',
  'IDENTITY_PROVIDER_UNAVAILABLE',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_NOT_REPLAYABLE',
  'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT',
  'MEMBERSHIP_CLOSED',
  'MEMBERSHIP_INVALID',
  'MEMBERSHIP_JOIN_UNAVAILABLE',
  'CUSTOMER_360_NOT_FOUND',
  'CRM_INVALID',
  'CRM_NOT_FOUND',
  'CRM_ACCESS_CHANGED',
  'CRM_CONFLICT',
  'CRM_SOURCE_CHANGED',
  'CRM_EXPORT_EXPIRED',
  'CRM_EXPORT_NOT_READY',
  'CRM_EXPORT_LIMIT',
  'CRM_UNAVAILABLE',
  'DIRECTORY_INVALID',
  'DIRECTORY_NOT_FOUND',
  'DIRECTORY_ACCESS_DENIED',
  'DIRECTORY_VERSION_CONFLICT',
  'DIRECTORY_UNAVAILABLE',
  'CUSTOMER_360_INVALID',
  'CUSTOMER_NOTE_CONFLICT',
  'SEGMENT_INVALID',
  'SEGMENT_NOT_FOUND',
  'SEGMENT_CONFLICT',
  'SEGMENT_VERSION_CONFLICT',
  'SEGMENT_PREVIEW_CHANGED',
  'SEGMENT_SCOPE_DENIED',
  'SEGMENT_PREVIEW_UNAVAILABLE',
  'MEMBERSHIP_NOT_FOUND',
  'BIRTHDAY_CONSENT_REQUIRED',
  'WALLET_MESSAGE_TOO_SOON',
  'WALLET_MESSAGE_NO_AUDIENCE',
  'WALLET_CARD_IMAGE_NOT_FOUND',
  'CUSTOMER_IMPORT_DISABLED',
  'CUSTOMER_CONTACT_LIMIT_REACHED',
  'CUSTOMER_CONTACT_NOT_FOUND',
  'ONBOARDING_ALREADY_COMPLETED',
  'ONBOARDING_NOT_FOUND',
  'ONBOARDING_NOT_READY',
  'ONBOARDING_PUBLICATION_IN_PROGRESS',
  'ONBOARDING_PUBLICATION_CONFLICT',
  'ONBOARDING_RESOURCE_CONFLICT',
  'ONBOARDING_VERSION_CONFLICT',
  'ONBOARDING_VERSION_REQUIRED',
  'PLATFORM_ACCESS_DENIED',
  'PLATFORM_NOT_FOUND',
  'PLATFORM_VERSION_CONFLICT',
  'PROGRAM_ALREADY_EXISTS',
  'PROGRAM_EXPIRATION_POLICY_INVALID',
  'PROGRAM_DRAFT_INCOMPLETE',
  'PROGRAM_INVALID',
  'PROGRAM_NOT_FOUND',
  'PROGRAM_RULE_INCOMPATIBLE',
  'PROGRAM_RULE_INVALID',
  'PROGRAM_TIER_INVALID',
  'PROGRAM_VERSION_NOT_DRAFT',
  'PROGRAM_VERSION_NOT_FOUND',
  'PROGRAM_VERSION_PRECONDITION_FAILED',
  'PROGRAM_VERSION_REQUIRED',
  'PROGRAM_VERSION_NOT_AVAILABLE',
  'POS_EVENT_INVALID',
  'POS_MAPPING_NOT_FOUND',
  'POS_MAPPING_VERSION_CONFLICT',
  'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE',
  'POS_WEBHOOK_PAYLOAD_TOO_LARGE',
  'POS_WEBHOOK_RATE_LIMITED',
  'POS_WEBHOOK_UNAUTHORIZED',
  'QR_SCOPE_INVALID',
  'QR_STATE_INVALID',
  'QR_TOKEN_INVALID',
  'REWARD_ARCHIVED',
  'REWARD_CONDITIONS_INVALID',
  'REWARD_COST_INVALID',
  'REWARD_GRANT_INVALID',
  'REWARD_GRANT_MEMBERSHIP_NOT_ELIGIBLE',
  'REWARD_GRANT_NOT_FOUND',
  'REWARD_GRANT_NOT_USABLE',
  'REWARD_GRANT_SOURCE_CONFLICT',
  'REWARD_GRANT_VERSION_NOT_AVAILABLE',
  'REWARD_INVALID',
  'REWARD_NOT_FOUND',
  'REWARD_PROGRAM_UNIT_MISMATCH',
  'REWARD_STOCK_BELOW_RESERVED',
  'REWARD_STOCK_INVALID',
  'REWARD_STOCK_NOT_FOUND',
  'REWARD_STOCK_VERSION_CONFLICT',
  'REWARD_STOCK_VERSION_REQUIRED',
  'REWARD_VERSION_NOT_DRAFT',
  'REWARD_VERSION_NOT_FOUND',
  'REWARD_VERSION_PRECONDITION_FAILED',
  'REWARD_VERSION_PROTECTED',
  'REWARD_VERSION_REQUIRED',
  'REDEMPTION_DEBT_OUTSTANDING',
  'REDEMPTION_GRANT_CONFLICT',
  'REDEMPTION_GRANT_INVALID',
  'REDEMPTION_INSUFFICIENT_STOCK',
  'REDEMPTION_INSUFFICIENT_UNITS',
  'REDEMPTION_INTENT_CONFLICT',
  'REDEMPTION_INVALID',
  'REDEMPTION_NOT_FOUND',
  'REDEMPTION_NOT_RESERVED',
  'REDEMPTION_FULFILLMENT_NOT_FOUND',
  'REDEMPTION_FULFILLMENT_NOT_RESERVED',
  'REDEMPTION_VERSION_UNAVAILABLE',
  'REDEMPTION_COUNTER_READING_INVALID',
  'REDEMPTION_COUNTER_CODE_INVALID',
  'REDEMPTION_COUNTER_CODE_LOCKED',
  'REDEMPTION_COUNTER_NO_REWARD',
  'RESULTS_PERIOD_INVALID',
  'RESULTS_STORE_NOT_FOUND',
  'RETURN_QUANTITY_EXCEEDS_SOURCE',
  'SESSION_INVALID',
  'SESSION_REVOKED',
  'STAFF_ACCESS_DENIED',
  'STAFF_IDENTITY_REVOKED',
  'STAFF_MEMBERSHIP_REVOKED',
  'STAFF_SCOPE_REQUIRED',
  'STAFF_STATE_INVALID',
  'STAFF_STORE_FORBIDDEN',
  'STORE_CODE_CONFLICT',
  'STORE_INVALID',
  'STORE_NOT_FOUND',
  'STORE_NOT_OPERATIONAL',
  'STORE_TERMINAL_ACTIVATION_INVALID',
  'STORE_TERMINAL_NOT_FOUND',
  'STORE_TERMINAL_SCOPE_INVALID',
  'STORE_TERMINAL_STORE_INACTIVE',
  'STORE_VERSION_CONFLICT',
  'STORE_VERSION_REQUIRED',
  'STREAK_INVALID',
  'STREAK_MEMBERSHIP_NOT_FOUND',
  'STREAK_PROGRAM_UNAVAILABLE',
  'STREAK_VERSION_IMMUTABLE',
  'TENANT_INVALID',
  'TENANT_NOT_FOUND',
  'TENANT_NOT_OPERATIONAL',
  'TENANT_SLUG_CONFLICT',
  'TIER_INVALID',
  'TIER_MEMBERSHIP_NOT_FOUND',
  'TIER_PROGRAM_UNAVAILABLE',
  'TIER_REEVALUATION_OUT_OF_ORDER',
  'TIER_VERSION_IMMUTABLE',
  'VALIDATION_FAILED',
  'WALLET_CARD_CODE_INVALID',
  'WALLET_CARD_MEMBERSHIP_INACTIVE',
  'WALLET_CARD_SCOPE_INVALID',
] as const;

export const apiErrorCodeSchema = z.enum(apiErrorCodeValues);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorStatuses = {
  CAMPAIGN_INVALID: [422],
  CAMPAIGN_NOT_FOUND: [404],
  CAMPAIGN_ACCESS_DENIED: [403],
  CAMPAIGN_VERSION_CONFLICT: [412],
  CAMPAIGN_SOURCE_CHANGED: [409],
  CAMPAIGN_STATE_CONFLICT: [409],
  CAMPAIGN_AUDIENCE_LIMIT: [422],
  CAMPAIGN_UNAVAILABLE: [503],

  ADJUSTMENT_ACTIVITY_NOT_FOUND: [404],
  ADJUSTMENT_INVALID: [422],
  ADJUSTMENT_SOURCE_CONFLICT: [409],
  CHALLENGE_INVALID: [422],
  CHALLENGE_MEMBERSHIP_NOT_ELIGIBLE: [422],
  CHALLENGE_MEMBERSHIP_NOT_FOUND: [404],
  CHALLENGE_PROGRAM_UNAVAILABLE: [404],
  CHALLENGE_VERSION_IMMUTABLE: [409],
  ACTIVITY_INVALID: [422],
  ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE: [409],
  ACTIVITY_SOURCE_CONFLICT: [409],
  ACTIVITY_VISIT_TOO_SOON: [409],
  AUTHENTICATION_REQUIRED: [401],
  CONSENT_INVALID: [422],
  CONSENT_MEMBERSHIP_CLOSED: [409],
  CONSENT_NOT_FOUND: [404],
  CONSENT_POLICY_VERSION_MISMATCH: [409],
  CUSTOMER_CLOSED: [409],
  CUSTOMER_ERASURE_INVALID: [409],
  CUSTOMER_EXPORT_INVALID: [409],
  CUSTOMER_EXPORT_UNAVAILABLE: [404],
  CUSTOMER_LOYALTY_INVALID: [422],
  CUSTOMER_LOYALTY_NOT_FOUND: [404],
  CUSTOMER_LOYALTY_PROGRAM_UNAVAILABLE: [409],
  ENGAGEMENT_SIMULATION_INVALID: [422],
  ENGAGEMENT_SIMULATION_NOT_DRAFT: [409],
  IDENTITY_PROVIDER_UNAVAILABLE: [503],
  IDEMPOTENCY_KEY_REUSED: [409],
  IDEMPOTENCY_NOT_REPLAYABLE: [409],
  LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT: [409],
  MEMBERSHIP_CLOSED: [409],
  MEMBERSHIP_INVALID: [422],
  MEMBERSHIP_JOIN_UNAVAILABLE: [409],
  CUSTOMER_360_NOT_FOUND: [404],
  CRM_INVALID: [422],
  CRM_NOT_FOUND: [404],
  CRM_ACCESS_CHANGED: [403],
  CRM_CONFLICT: [409],
  CRM_SOURCE_CHANGED: [412],
  CRM_EXPORT_EXPIRED: [410],
  CRM_EXPORT_NOT_READY: [409],
  CRM_EXPORT_LIMIT: [422],
  CRM_UNAVAILABLE: [503],
  DIRECTORY_INVALID: [422],
  DIRECTORY_NOT_FOUND: [404],
  DIRECTORY_ACCESS_DENIED: [403],
  DIRECTORY_VERSION_CONFLICT: [412],
  DIRECTORY_UNAVAILABLE: [503],
  CUSTOMER_360_INVALID: [422],
  CUSTOMER_NOTE_CONFLICT: [409],
  SEGMENT_INVALID: [422],
  SEGMENT_NOT_FOUND: [404],
  SEGMENT_CONFLICT: [409],
  SEGMENT_VERSION_CONFLICT: [412],
  SEGMENT_PREVIEW_CHANGED: [409],
  SEGMENT_SCOPE_DENIED: [403],
  SEGMENT_PREVIEW_UNAVAILABLE: [503],
  MEMBERSHIP_NOT_FOUND: [404],
  BIRTHDAY_CONSENT_REQUIRED: [409],
  WALLET_MESSAGE_TOO_SOON: [409],
  WALLET_MESSAGE_NO_AUDIENCE: [409],
  WALLET_CARD_IMAGE_NOT_FOUND: [404],
  CUSTOMER_IMPORT_DISABLED: [409],
  CUSTOMER_CONTACT_LIMIT_REACHED: [409],
  CUSTOMER_CONTACT_NOT_FOUND: [404],
  ONBOARDING_ALREADY_COMPLETED: [409],
  ONBOARDING_NOT_FOUND: [404],
  ONBOARDING_NOT_READY: [409],
  ONBOARDING_PUBLICATION_IN_PROGRESS: [409],
  ONBOARDING_PUBLICATION_CONFLICT: [412],
  ONBOARDING_RESOURCE_CONFLICT: [409],
  ONBOARDING_VERSION_CONFLICT: [412],
  ONBOARDING_VERSION_REQUIRED: [428],
  PLATFORM_ACCESS_DENIED: [403],
  PLATFORM_NOT_FOUND: [404],
  PLATFORM_VERSION_CONFLICT: [409],
  PROGRAM_ALREADY_EXISTS: [409],
  PROGRAM_EXPIRATION_POLICY_INVALID: [422],
  PROGRAM_DRAFT_INCOMPLETE: [422],
  PROGRAM_INVALID: [422],
  PROGRAM_NOT_FOUND: [404],
  PROGRAM_RULE_INCOMPATIBLE: [422],
  PROGRAM_RULE_INVALID: [422],
  PROGRAM_TIER_INVALID: [422],
  PROGRAM_VERSION_NOT_DRAFT: [409],
  PROGRAM_VERSION_NOT_FOUND: [404],
  PROGRAM_VERSION_PRECONDITION_FAILED: [412],
  PROGRAM_VERSION_REQUIRED: [428],
  PROGRAM_VERSION_NOT_AVAILABLE: [409],
  POS_EVENT_INVALID: [422],
  POS_MAPPING_NOT_FOUND: [404],
  POS_MAPPING_VERSION_CONFLICT: [412],
  POS_WEBHOOK_CONFIGURATION_UNAVAILABLE: [503],
  POS_WEBHOOK_PAYLOAD_TOO_LARGE: [413],
  POS_WEBHOOK_RATE_LIMITED: [429],
  POS_WEBHOOK_UNAUTHORIZED: [401],
  QR_SCOPE_INVALID: [403],
  QR_STATE_INVALID: [409],
  QR_TOKEN_INVALID: [409],
  REWARD_ARCHIVED: [409],
  REWARD_CONDITIONS_INVALID: [422],
  REWARD_COST_INVALID: [422],
  REWARD_GRANT_INVALID: [422],
  REWARD_GRANT_MEMBERSHIP_NOT_ELIGIBLE: [409],
  REWARD_GRANT_NOT_FOUND: [404],
  REWARD_GRANT_NOT_USABLE: [409],
  REWARD_GRANT_SOURCE_CONFLICT: [409],
  REWARD_GRANT_VERSION_NOT_AVAILABLE: [409],
  REWARD_INVALID: [422],
  REWARD_NOT_FOUND: [404],
  REWARD_PROGRAM_UNIT_MISMATCH: [409],
  REWARD_STOCK_BELOW_RESERVED: [409],
  REWARD_STOCK_INVALID: [422],
  REWARD_STOCK_NOT_FOUND: [404],
  REWARD_STOCK_VERSION_CONFLICT: [412],
  REWARD_STOCK_VERSION_REQUIRED: [428],
  REWARD_VERSION_NOT_DRAFT: [409],
  REWARD_VERSION_NOT_FOUND: [404],
  REWARD_VERSION_PRECONDITION_FAILED: [412],
  REWARD_VERSION_PROTECTED: [409],
  REWARD_VERSION_REQUIRED: [428],
  REDEMPTION_DEBT_OUTSTANDING: [409],
  REDEMPTION_GRANT_CONFLICT: [409],
  REDEMPTION_GRANT_INVALID: [409],
  REDEMPTION_INSUFFICIENT_STOCK: [409],
  REDEMPTION_INSUFFICIENT_UNITS: [409],
  REDEMPTION_INTENT_CONFLICT: [409],
  REDEMPTION_INVALID: [422],
  REDEMPTION_NOT_FOUND: [404],
  REDEMPTION_NOT_RESERVED: [409],
  REDEMPTION_FULFILLMENT_NOT_FOUND: [404],
  REDEMPTION_FULFILLMENT_NOT_RESERVED: [409],
  REDEMPTION_VERSION_UNAVAILABLE: [409],
  REDEMPTION_COUNTER_READING_INVALID: [409],
  REDEMPTION_COUNTER_CODE_INVALID: [409],
  REDEMPTION_COUNTER_CODE_LOCKED: [429],
  REDEMPTION_COUNTER_NO_REWARD: [409],
  RESULTS_PERIOD_INVALID: [422],
  RESULTS_STORE_NOT_FOUND: [404],
  RETURN_QUANTITY_EXCEEDS_SOURCE: [409],
  SESSION_INVALID: [401],
  SESSION_REVOKED: [401],
  STAFF_ACCESS_DENIED: [403],
  STAFF_IDENTITY_REVOKED: [403],
  STAFF_MEMBERSHIP_REVOKED: [403],
  STAFF_SCOPE_REQUIRED: [403],
  STAFF_STATE_INVALID: [403],
  STAFF_STORE_FORBIDDEN: [403],
  STORE_CODE_CONFLICT: [409],
  STORE_INVALID: [422],
  STORE_NOT_FOUND: [404],
  STORE_NOT_OPERATIONAL: [409],
  STORE_TERMINAL_ACTIVATION_INVALID: [409],
  STORE_TERMINAL_NOT_FOUND: [404],
  STORE_TERMINAL_SCOPE_INVALID: [403],
  STORE_TERMINAL_STORE_INACTIVE: [409],
  STORE_VERSION_CONFLICT: [412],
  STORE_VERSION_REQUIRED: [428],
  STREAK_INVALID: [422],
  STREAK_MEMBERSHIP_NOT_FOUND: [404],
  STREAK_PROGRAM_UNAVAILABLE: [404],
  STREAK_VERSION_IMMUTABLE: [409],
  TENANT_INVALID: [422],
  TENANT_NOT_FOUND: [404, 422],
  TENANT_NOT_OPERATIONAL: [409, 422],
  TENANT_SLUG_CONFLICT: [409],
  TIER_INVALID: [422],
  TIER_MEMBERSHIP_NOT_FOUND: [404],
  TIER_PROGRAM_UNAVAILABLE: [404],
  TIER_REEVALUATION_OUT_OF_ORDER: [409],
  TIER_VERSION_IMMUTABLE: [409],
  VALIDATION_FAILED: [422],
  WALLET_CARD_CODE_INVALID: [409],
  WALLET_CARD_MEMBERSHIP_INACTIVE: [409],
  WALLET_CARD_SCOPE_INVALID: [403],
} as const satisfies Record<ApiErrorCode, readonly number[]>;

export const problemErrorSchema = z
  .object({
    path: z.string(),
    code: z.string(),
  })
  .strict();

export const problemDetailSchema = z
  .object({
    type: z.string().url(),
    title: z.string(),
    status: z.number().int(),
    code: apiErrorCodeSchema,
    detail: z.string(),
    instance: z.string(),
    requestId: z.guid(),
    errors: z.array(problemErrorSchema).optional(),
  })
  .strict()
  .superRefine((problem, context) => {
    const statuses: readonly number[] = apiErrorStatuses[problem.code];
    if (!statuses.includes(problem.status)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `HTTP status is not declared for ${problem.code}.`,
        path: ['status'],
      });
    }
  });

export type ProblemError = z.infer<typeof problemErrorSchema>;
export type ProblemDetail = z.infer<typeof problemDetailSchema>;

export const domainEventMetadataSchema = z.object({
  eventId: z.guid(),
  tenantId: z.guid().nullable(),
  aggregateType: z.string().min(1),
  aggregateId: z.guid(),
  aggregateVersion: positiveDecimalIntegerSchema,
  occurredAt: isoDateTime(),
  recordedAt: isoDateTime(),
  correlationId: z.guid(),
  causationId: z.guid().nullable(),
  actorRef: z.string().min(1),
});

export const tenantCreatedEventV1PayloadSchema = z
  .object({
    name: z.string().min(1).max(120),
    slug: z.string().min(1).max(100),
    locale: z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u),
  })
  .strict();

export const storeCreatedEventV1PayloadSchema = z
  .object({
    name: z.string().min(1).max(120),
    code: z.string().min(1).max(100),
    timezone: timezoneSchema,
  })
  .strict();

export const membershipJoinedEventV1PayloadSchema = z.object({ customerId: z.guid() }).strict();

export const consentDecisionRecordedEventV1PayloadSchema = z
  .object({
    membershipId: z.guid(),
    channel: recordedConsentChannelSchema,
    decision: consentDecisionValueSchema,
    policyVersion: z.string().min(1).max(100),
  })
  .strict();

export const activityAcceptedEventV1PayloadSchema = z
  .object({
    activityId: z.guid(),
    membershipId: z.guid(),
    storeId: z.guid(),
    programVersionId: z.guid(),
    unit: programModeSchema,
    earnedQuantity: positiveDecimalIntegerSchema,
    accountId: z.guid(),
    ledgerEntryId: z.guid(),
  })
  .strict();

export const loyaltyAdjustedEventV1PayloadSchema = z
  .object({
    adjustmentId: z.guid(),
    activityId: z.guid(),
    accountId: z.guid(),
    ledgerEntryId: z.guid(),
    kind: z.enum(['RETURN', 'CORRECTION']),
    unit: programModeSchema,
    quantity: positiveDecimalIntegerSchema,
    balance: decimalIntegerSchema,
    available: nonNegativeDecimalIntegerSchema,
    debt: nonNegativeDecimalIntegerSchema,
  })
  .strict();

export const loyaltyExpiredEventV1PayloadSchema = z
  .object({
    lotId: z.guid(),
    accountId: z.guid(),
    ledgerEntryId: z.guid(),
    quantity: positiveDecimalIntegerSchema,
    balance: decimalIntegerSchema,
    available: nonNegativeDecimalIntegerSchema,
    debt: nonNegativeDecimalIntegerSchema,
    expiredAt: isoDateTime(),
  })
  .strict();

export const rewardChangedEventV1PayloadSchema = z
  .object({
    action: z.enum(['CREATED', 'DRAFT_CREATED', 'DRAFT_UPDATED', 'PUBLISHED', 'ARCHIVED']),
    rewardId: z.guid(),
    rewardVersionId: z.guid().nullable(),
    rewardVersion: z.number().int().positive().nullable(),
  })
  .strict();

export const rewardStockUpdatedEventV1PayloadSchema = z
  .object({
    rewardId: z.guid(),
    stockId: z.guid(),
    storeId: z.guid(),
    mode: rewardStockModeSchema,
    remainingQuantity: postgresNonNegativeBigintSchema.nullable(),
    reservedQuantity: postgresNonNegativeBigintSchema,
    availableQuantity: postgresNonNegativeBigintSchema.nullable(),
  })
  .strict();

export const rewardGrantedEventV1PayloadSchema = z
  .object({
    grantId: z.guid(),
    membershipId: z.guid(),
    rewardVersionId: z.guid(),
    grantedAt: isoDateTime(),
    expiresAt: isoDateTime().nullable(),
  })
  .strict();

export const tierChangedEventV1PayloadSchema = z
  .object({
    membershipId: z.guid(),
    programVersionId: z.guid(),
    previousTierDefinitionId: z.guid().nullable(),
    tierDefinitionId: z.guid().nullable(),
    qualifyingUnits: nonNegativeDecimalIntegerSchema,
    effectiveAt: isoDateTime(),
  })
  .strict();

export const challengeCompletedEventV1PayloadSchema = z
  .object({
    challengeId: z.guid(),
    challengeProgressId: z.guid(),
    membershipId: z.guid(),
    programVersionId: z.guid(),
    progress: nonNegativeDecimalIntegerSchema,
    target: positiveDecimalIntegerSchema,
    completedAt: isoDateTime(),
    bonusUnits: nonNegativeDecimalIntegerSchema,
    bonusLedgerEntryId: z.guid().nullable(),
    rewardGrantId: z.guid().nullable(),
  })
  .strict();

export const streakChangedEventV1PayloadSchema = z
  .object({
    streakRuleId: z.guid(),
    streakProgressId: z.guid(),
    streakPeriodId: z.guid(),
    membershipId: z.guid(),
    programVersionId: z.guid(),
    periodStartLocal: localDateSchema,
    success: z.boolean(),
    consecutiveSuccesses: z.number().int().nonnegative(),
    seriesStartedOn: localDateSchema.nullable(),
    changedAt: isoDateTime(),
    bonusLedgerEntryId: z.guid().nullable(),
  })
  .strict();

export const redemptionEventV1PayloadSchema = z
  .object({
    redemptionId: z.guid(),
    membershipId: z.guid(),
    rewardVersionId: z.guid(),
    storeId: z.guid(),
    grantId: z.guid().nullable(),
    unit: programModeSchema,
    costUnits: postgresNonNegativeBigintSchema,
    reservedAt: isoDateTime(),
    expiresAt: isoDateTime(),
    fulfilledAt: isoDateTime().optional(),
    status: redemptionStatusSchema,
  })
  .strict();

export const redemptionFulfilledEventV1PayloadSchema = redemptionEventV1PayloadSchema.extend({
  fulfilledAt: isoDateTime(),
  status: z.literal('FULFILLED'),
});

export const tenantCreatedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('tenant.created'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('tenant'),
    payload: tenantCreatedEventV1PayloadSchema,
  })
  .strict();

export const storeCreatedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('store.created'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('store'),
    payload: storeCreatedEventV1PayloadSchema,
  })
  .strict();

export const membershipJoinedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('membership.joined'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('membership'),
    payload: membershipJoinedEventV1PayloadSchema,
  })
  .strict();

export const consentDecisionRecordedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('consent.decision-recorded'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('membership-consent'),
    payload: consentDecisionRecordedEventV1PayloadSchema,
  })
  .strict();

export const activityAcceptedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('activity.accepted'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('activity'),
    payload: activityAcceptedEventV1PayloadSchema,
  })
  .strict();

export const loyaltyAdjustedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('loyalty.adjusted'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('activity-reversal'),
    payload: loyaltyAdjustedEventV1PayloadSchema,
  })
  .strict();

export const loyaltyExpiredEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('loyalty.expired'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('point-lot'),
    payload: loyaltyExpiredEventV1PayloadSchema,
  })
  .strict();

export const rewardChangedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('reward.changed'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('reward'),
    payload: rewardChangedEventV1PayloadSchema,
  })
  .strict();

export const rewardStockUpdatedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('reward.stock-updated'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('reward-stock'),
    payload: rewardStockUpdatedEventV1PayloadSchema,
  })
  .strict();

export const rewardGrantedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('reward.granted'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('reward-grant'),
    payload: rewardGrantedEventV1PayloadSchema,
  })
  .strict();

export const tierChangedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('tier.changed'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('membership-tier'),
    payload: tierChangedEventV1PayloadSchema,
  })
  .strict();

export const challengeCompletedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('challenge.completed'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('challenge-progress'),
    payload: challengeCompletedEventV1PayloadSchema,
  })
  .strict();

export const streakChangedEventV1Schema = domainEventMetadataSchema
  .extend({
    type: z.literal('streak.changed'),
    schemaVersion: z.literal(1),
    tenantId: z.guid(),
    aggregateType: z.literal('membership-streak'),
    payload: streakChangedEventV1PayloadSchema,
  })
  .strict();

const redemptionEventBaseSchema = domainEventMetadataSchema.extend({
  schemaVersion: z.literal(1),
  tenantId: z.guid(),
  aggregateType: z.literal('redemption'),
  payload: redemptionEventV1PayloadSchema,
});
export const redemptionReservedEventV1Schema = redemptionEventBaseSchema
  .extend({ type: z.literal('redemption.reserved') })
  .strict();
export const redemptionCancelledEventV1Schema = redemptionEventBaseSchema
  .extend({ type: z.literal('redemption.cancelled') })
  .strict();
export const redemptionExpiredEventV1Schema = redemptionEventBaseSchema
  .extend({ type: z.literal('redemption.expired') })
  .strict();
export const redemptionFulfilledEventV1Schema = redemptionEventBaseSchema
  .extend({
    type: z.literal('redemption.fulfilled'),
    payload: redemptionFulfilledEventV1PayloadSchema,
  })
  .strict();

export const domainEventRegistry = {
  'activity.accepted': {
    1: {
      eventSchema: activityAcceptedEventV1Schema,
      payloadSchema: activityAcceptedEventV1PayloadSchema,
    },
  },
  'loyalty.adjusted': {
    1: {
      eventSchema: loyaltyAdjustedEventV1Schema,
      payloadSchema: loyaltyAdjustedEventV1PayloadSchema,
    },
  },
  'loyalty.expired': {
    1: {
      eventSchema: loyaltyExpiredEventV1Schema,
      payloadSchema: loyaltyExpiredEventV1PayloadSchema,
    },
  },
  'reward.changed': {
    1: {
      eventSchema: rewardChangedEventV1Schema,
      payloadSchema: rewardChangedEventV1PayloadSchema,
    },
  },
  'reward.stock-updated': {
    1: {
      eventSchema: rewardStockUpdatedEventV1Schema,
      payloadSchema: rewardStockUpdatedEventV1PayloadSchema,
    },
  },
  'reward.granted': {
    1: {
      eventSchema: rewardGrantedEventV1Schema,
      payloadSchema: rewardGrantedEventV1PayloadSchema,
    },
  },
  'tier.changed': {
    1: { eventSchema: tierChangedEventV1Schema, payloadSchema: tierChangedEventV1PayloadSchema },
  },
  'challenge.completed': {
    1: {
      eventSchema: challengeCompletedEventV1Schema,
      payloadSchema: challengeCompletedEventV1PayloadSchema,
    },
  },
  'streak.changed': {
    1: {
      eventSchema: streakChangedEventV1Schema,
      payloadSchema: streakChangedEventV1PayloadSchema,
    },
  },
  'redemption.reserved': {
    1: {
      eventSchema: redemptionReservedEventV1Schema,
      payloadSchema: redemptionEventV1PayloadSchema,
    },
  },
  'redemption.cancelled': {
    1: {
      eventSchema: redemptionCancelledEventV1Schema,
      payloadSchema: redemptionEventV1PayloadSchema,
    },
  },
  'redemption.expired': {
    1: {
      eventSchema: redemptionExpiredEventV1Schema,
      payloadSchema: redemptionEventV1PayloadSchema,
    },
  },
  'redemption.fulfilled': {
    1: {
      eventSchema: redemptionFulfilledEventV1Schema,
      payloadSchema: redemptionFulfilledEventV1PayloadSchema,
    },
  },
  'consent.decision-recorded': {
    1: {
      eventSchema: consentDecisionRecordedEventV1Schema,
      payloadSchema: consentDecisionRecordedEventV1PayloadSchema,
    },
  },
  'membership.joined': {
    1: {
      eventSchema: membershipJoinedEventV1Schema,
      payloadSchema: membershipJoinedEventV1PayloadSchema,
    },
  },
  'store.created': {
    1: { eventSchema: storeCreatedEventV1Schema, payloadSchema: storeCreatedEventV1PayloadSchema },
  },
  'tenant.created': {
    1: {
      eventSchema: tenantCreatedEventV1Schema,
      payloadSchema: tenantCreatedEventV1PayloadSchema,
    },
  },
} as const;

export const domainEventEnvelopeSchema = z.union([
  activityAcceptedEventV1Schema,
  loyaltyAdjustedEventV1Schema,
  loyaltyExpiredEventV1Schema,
  rewardChangedEventV1Schema,
  rewardStockUpdatedEventV1Schema,
  rewardGrantedEventV1Schema,
  tierChangedEventV1Schema,
  challengeCompletedEventV1Schema,
  streakChangedEventV1Schema,
  redemptionReservedEventV1Schema,
  redemptionCancelledEventV1Schema,
  redemptionExpiredEventV1Schema,
  redemptionFulfilledEventV1Schema,
  consentDecisionRecordedEventV1Schema,
  membershipJoinedEventV1Schema,
  storeCreatedEventV1Schema,
  tenantCreatedEventV1Schema,
]);

export type TenantCreatedEventV1Payload = z.infer<typeof tenantCreatedEventV1PayloadSchema>;
export type StoreCreatedEventV1Payload = z.infer<typeof storeCreatedEventV1PayloadSchema>;
export type TenantCreatedEventV1 = z.infer<typeof tenantCreatedEventV1Schema>;
export type StoreCreatedEventV1 = z.infer<typeof storeCreatedEventV1Schema>;
export type MembershipJoinedEventV1Payload = z.infer<typeof membershipJoinedEventV1PayloadSchema>;
export type MembershipJoinedEventV1 = z.infer<typeof membershipJoinedEventV1Schema>;
export type ConsentDecisionRecordedEventV1Payload = z.infer<
  typeof consentDecisionRecordedEventV1PayloadSchema
>;
export type ConsentDecisionRecordedEventV1 = z.infer<typeof consentDecisionRecordedEventV1Schema>;
export type ActivityAcceptedEventV1Payload = z.infer<typeof activityAcceptedEventV1PayloadSchema>;
export type ActivityAcceptedEventV1 = z.infer<typeof activityAcceptedEventV1Schema>;
export type LoyaltyAdjustedEventV1Payload = z.infer<typeof loyaltyAdjustedEventV1PayloadSchema>;
export type LoyaltyAdjustedEventV1 = z.infer<typeof loyaltyAdjustedEventV1Schema>;
export type LoyaltyExpiredEventV1Payload = z.infer<typeof loyaltyExpiredEventV1PayloadSchema>;
export type LoyaltyExpiredEventV1 = z.infer<typeof loyaltyExpiredEventV1Schema>;
export type RewardChangedEventV1Payload = z.infer<typeof rewardChangedEventV1PayloadSchema>;
export type RewardChangedEventV1 = z.infer<typeof rewardChangedEventV1Schema>;
export type RewardStockUpdatedEventV1Payload = z.infer<
  typeof rewardStockUpdatedEventV1PayloadSchema
>;
export type RewardStockUpdatedEventV1 = z.infer<typeof rewardStockUpdatedEventV1Schema>;
export type RewardGrantedEventV1Payload = z.infer<typeof rewardGrantedEventV1PayloadSchema>;
export type RewardGrantedEventV1 = z.infer<typeof rewardGrantedEventV1Schema>;
export type TierChangedEventV1Payload = z.infer<typeof tierChangedEventV1PayloadSchema>;
export type TierChangedEventV1 = z.infer<typeof tierChangedEventV1Schema>;
export type ChallengeCompletedEventV1Payload = z.infer<
  typeof challengeCompletedEventV1PayloadSchema
>;
export type ChallengeCompletedEventV1 = z.infer<typeof challengeCompletedEventV1Schema>;
export type StreakChangedEventV1Payload = z.infer<typeof streakChangedEventV1PayloadSchema>;
export type StreakChangedEventV1 = z.infer<typeof streakChangedEventV1Schema>;
export type RedemptionReservedEventV1 = z.infer<typeof redemptionReservedEventV1Schema>;
export type RedemptionCancelledEventV1 = z.infer<typeof redemptionCancelledEventV1Schema>;
export type RedemptionExpiredEventV1 = z.infer<typeof redemptionExpiredEventV1Schema>;
export type RedemptionFulfilledEventV1Payload = z.infer<
  typeof redemptionFulfilledEventV1PayloadSchema
>;
export type RedemptionFulfilledEventV1 = z.infer<typeof redemptionFulfilledEventV1Schema>;
export type DomainEvent = z.infer<typeof domainEventEnvelopeSchema>;
export type DomainEventType = keyof typeof domainEventRegistry;

export type LoyaltyUnit = 'POINTS' | 'VISITS';
// Integer amounts cross JSON boundaries as decimal strings; never monetary values.
export type Quantity = z.infer<typeof decimalIntegerSchema>;

export function parseDomainEvent(value: unknown): DomainEvent {
  const identity = z
    .object({ type: z.string(), schemaVersion: z.number().int().positive() })
    .passthrough()
    .parse(value);
  const versions = domainEventRegistry[identity.type as DomainEventType];
  if (!versions) throw new Error(`Unknown domain event type: ${identity.type}.`);
  const registration = (
    versions as unknown as Record<number, { eventSchema: { parse(input: unknown): unknown } }>
  )[identity.schemaVersion];
  if (!registration) {
    throw new Error(
      `Unknown schema version ${identity.schemaVersion} for domain event ${identity.type}.`,
    );
  }
  return registration.eventSchema.parse(value) as DomainEvent;
}
export * from './customer-360';
export * from './segments';

export * from './crm-governance';
export {
  publicStoreSchema,
  publicDirectoryPageSchema,
  directorySettingsSchema,
  directoryTenantSaveSchema,
  directoryStoreSaveSchema,
  directoryCategorySchema,
  directoryStoreInputSchema,
  directorySearchSchema,
  type DirectoryStoreInput,
  type DirectorySearch,
  type PublicStore,
  type PublicDirectoryPage,
  type DirectorySettings,
} from './public-directory';

export * from './campaigns';
