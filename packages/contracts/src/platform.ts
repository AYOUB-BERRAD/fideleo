import { z } from 'zod';

/** Console superadmin, offres et abonnements suivis à la main (FID-83, ADR-017). */
const dateTime = () => z.string().datetime({ offset: true });

export const subscriptionPlanStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']);
export const billingPeriodSchema = z.enum(['MONTHLY', 'SEMIANNUAL', 'ANNUAL']);
export const storedSubscriptionStatusSchema = z.enum(['TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED']);
export const subscriptionStatusSchema = z.enum([
  'TRIAL',
  'ACTIVE',
  'PAST_DUE',
  'SUSPENDED',
  'CANCELLED',
]);
export const subscriptionPaymentMethodSchema = z.enum(['VIREMENT', 'ESPECES', 'AUTRE']);
export type BillingPeriodValue = z.infer<typeof billingPeriodSchema>;
export type SubscriptionStatusValue = z.infer<typeof subscriptionStatusSchema>;
export type SubscriptionPaymentMethodValue = z.infer<typeof subscriptionPaymentMethodSchema>;

const priceMad = z.number().int().min(0).max(1_000_000);
const version = z.number().int().min(1);

export const platformOperatorSchema = z
  .object({ displayName: z.string().min(1).max(200) })
  .strict();
export type PlatformOperator = z.infer<typeof platformOperatorSchema>;

export const platformOverviewSchema = z
  .object({
    merchants: z.number().int().min(0),
    newMerchantsLast30Days: z.number().int().min(0),
    byStatus: z
      .object({
        TRIAL: z.number().int().min(0),
        ACTIVE: z.number().int().min(0),
        PAST_DUE: z.number().int().min(0),
        SUSPENDED: z.number().int().min(0),
        CANCELLED: z.number().int().min(0),
      })
      .strict(),
    monthlyRecurringMad: z.number().int().min(0),
    activeMembers: z.number().int().min(0),
    acceptedActivitiesLast30Days: z.number().int().min(0),
    rewardGrantsLast30Days: z.number().int().min(0),
  })
  .strict();
export type PlatformOverviewResponse = z.infer<typeof platformOverviewSchema>;

export const platformMerchantSchema = z
  .object({
    tenantId: z.string().uuid(),
    tenantName: z.string().min(1).max(120),
    tenantStatus: z.string().min(1).max(40),
    createdAt: dateTime(),
    activity: z.string().min(1).max(40).nullable(),
    city: z.string().min(1).max(80).nullable(),
    planCode: z.string().min(2).max(32).nullable(),
    planName: z.string().min(1).max(40).nullable(),
    billingPeriod: billingPeriodSchema.nullable(),
    priceMad: priceMad.nullable(),
    status: subscriptionStatusSchema,
    trialEndsAt: dateTime().nullable(),
    paidUntil: dateTime().nullable(),
    activeMembers: z.number().int().min(0),
    lastActivityAt: dateTime().nullable(),
  })
  .strict();
export type PlatformMerchant = z.infer<typeof platformMerchantSchema>;

export const platformMerchantsSchema = z
  .object({ items: z.array(platformMerchantSchema) })
  .strict();
export type PlatformMerchantsResponse = z.infer<typeof platformMerchantsSchema>;

export const subscriptionPlanSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string().min(2).max(32),
    name: z.string().min(1).max(40),
    monthlyPriceMad: priceMad.nullable(),
    maxCustomers: z.number().int().min(1).nullable(),
    maxStores: z.number().int().min(1).nullable(),
    features: z.array(z.string().min(1).max(80)).max(8),
    status: subscriptionPlanStatusSchema,
    version,
    updatedAt: dateTime(),
  })
  .strict();
export type SubscriptionPlanResponse = z.infer<typeof subscriptionPlanSchema>;

export const subscriptionSettingsSchema = z
  .object({
    trialDays: z.number().int().min(0).max(365).nullable(),
    semiannualDiscountPercent: z.number().int().min(0).max(90).nullable(),
    annualDiscountPercent: z.number().int().min(0).max(90).nullable(),
    postTrialPlanId: z.string().uuid().nullable(),
    version,
    updatedAt: dateTime(),
  })
  .strict();
export type SubscriptionSettingsResponse = z.infer<typeof subscriptionSettingsSchema>;

export const platformCatalogSchema = z
  .object({ plans: z.array(subscriptionPlanSchema), settings: subscriptionSettingsSchema })
  .strict();
export type PlatformCatalogResponse = z.infer<typeof platformCatalogSchema>;

/** Offres publiées, lues sans compte par le site public (FID-108, ADR-017 §7). */
export const publicOfferSchema = z
  .object({
    code: z.string().min(2).max(32),
    name: z.string().min(1).max(40),
    monthlyPriceMad: priceMad,
    maxCustomers: z.number().int().min(1).nullable(),
    maxStores: z.number().int().min(1).nullable(),
    features: z.array(z.string().min(1).max(80)).max(8),
  })
  .strict();
export const publicOffersSchema = z
  .object({
    offers: z.array(publicOfferSchema),
    trialDays: z.number().int().min(0).max(365).nullable(),
    semiannualDiscountPercent: z.number().int().min(0).max(90).nullable(),
    annualDiscountPercent: z.number().int().min(0).max(90).nullable(),
  })
  .strict();
export type PublicOffersResponse = z.infer<typeof publicOffersSchema>;

const planFieldsSchema = z.object({
  name: z.string().trim().min(1).max(40),
  monthlyPriceMad: priceMad.nullable(),
  maxCustomers: z.number().int().min(1).max(10_000_000).nullable(),
  maxStores: z.number().int().min(1).max(10_000).nullable(),
  features: z.array(z.string().trim().min(1).max(80)).max(8),
  status: subscriptionPlanStatusSchema,
});

const createPlanRequestSchema = planFieldsSchema
  .extend({ code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/u) })
  .strict();
export type CreateSubscriptionPlanRequest = z.infer<typeof createPlanRequestSchema>;
export function parseCreateSubscriptionPlanRequest(value: unknown): CreateSubscriptionPlanRequest {
  return createPlanRequestSchema.parse(value);
}

const updatePlanRequestSchema = planFieldsSchema.extend({ expectedVersion: version }).strict();
export type UpdateSubscriptionPlanRequest = z.infer<typeof updatePlanRequestSchema>;
export function parseUpdateSubscriptionPlanRequest(value: unknown): UpdateSubscriptionPlanRequest {
  return updatePlanRequestSchema.parse(value);
}

const updateSettingsRequestSchema = z
  .object({
    trialDays: z.number().int().min(0).max(365).nullable(),
    semiannualDiscountPercent: z.number().int().min(0).max(90).nullable(),
    annualDiscountPercent: z.number().int().min(0).max(90).nullable(),
    postTrialPlanId: z.string().uuid().nullable(),
    expectedVersion: version,
  })
  .strict();
export type UpdateSubscriptionSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;
export function parseUpdateSubscriptionSettingsRequest(
  value: unknown,
): UpdateSubscriptionSettingsRequest {
  return updateSettingsRequestSchema.parse(value);
}

export const tenantSubscriptionSchema = z
  .object({
    planId: z.string().uuid(),
    billingPeriod: billingPeriodSchema,
    priceMad: priceMad.nullable(),
    status: storedSubscriptionStatusSchema,
    trialEndsAt: dateTime().nullable(),
    paidUntil: dateTime().nullable(),
    version,
  })
  .strict();

export const subscriptionPaymentSchema = z
  .object({
    id: z.string().uuid(),
    amountMad: z.number().int().min(1).max(10_000_000),
    method: subscriptionPaymentMethodSchema,
    reference: z.string().min(1).max(80).nullable(),
    receivedAt: dateTime(),
    coveredUntil: dateTime(),
    recordedAt: dateTime(),
    cancelledAt: dateTime().nullable(),
  })
  .strict();

export const merchantSubscriptionSchema = z
  .object({
    tenantId: z.string().uuid(),
    subscription: tenantSubscriptionSchema.nullable(),
    status: subscriptionStatusSchema,
    trialEndsAt: dateTime().nullable(),
    payments: z.array(subscriptionPaymentSchema),
  })
  .strict();
export type MerchantSubscriptionResponse = z.infer<typeof merchantSubscriptionSchema>;

const assignSubscriptionRequestSchema = z
  .object({
    planId: z.string().uuid(),
    billingPeriod: billingPeriodSchema,
    status: storedSubscriptionStatusSchema,
    trialEndsAt: dateTime().nullable().optional(),
    expectedVersion: version.nullable(),
  })
  .strict();
export type AssignSubscriptionRequest = z.infer<typeof assignSubscriptionRequestSchema>;
export function parseAssignSubscriptionRequest(value: unknown): AssignSubscriptionRequest {
  return assignSubscriptionRequestSchema.parse(value);
}

const recordPaymentRequestSchema = z
  .object({
    amountMad: z.number().int().min(1).max(10_000_000),
    method: subscriptionPaymentMethodSchema,
    reference: z.string().trim().max(80).nullable().optional(),
    receivedAt: dateTime(),
  })
  .strict();
export type RecordSubscriptionPaymentRequest = z.infer<typeof recordPaymentRequestSchema>;
export function parseRecordSubscriptionPaymentRequest(
  value: unknown,
): RecordSubscriptionPaymentRequest {
  return recordPaymentRequestSchema.parse(value);
}
