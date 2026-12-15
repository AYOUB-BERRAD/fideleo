import { z } from 'zod';

/** Inscription commerçant en libre-service (FID-81, ADR-016). */
export const businessActivitySchema = z.enum([
  'CAFE',
  'BARBER',
  'BEAUTY_INSTITUTE',
  'DRY_CLEANING',
  'BAKERY',
  'CAR_WASH',
  'GYM',
  'OTHER',
]);
export type BusinessActivity = z.infer<typeof businessActivitySchema>;

const merchantSignupRequestSchema = z
  .object({
    businessName: z.string().trim().min(1).max(120),
    activity: businessActivitySchema,
    city: z.string().trim().min(1).max(80),
    district: z.string().trim().max(80).nullable().optional(),
    whatsappPhone: z.string().trim().min(9).max(20),
  })
  .strict();
export type MerchantSignupRequest = z.infer<typeof merchantSignupRequestSchema>;

export function parseMerchantSignupRequest(value: unknown): MerchantSignupRequest {
  return merchantSignupRequestSchema.parse(value);
}

export const merchantSignupResponseSchema = z
  .object({
    tenantId: z.string().uuid(),
    tenantName: z.string().min(1).max(120),
    slug: z.string().min(3).max(63),
    profile: z
      .object({
        activity: businessActivitySchema,
        city: z.string().min(1).max(80),
        district: z.string().min(1).max(80).nullable(),
        whatsappPhone: z.string().regex(/^\+212[5-7]\d{8}$/u),
      })
      .strict(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MerchantSignupResponse = z.infer<typeof merchantSignupResponseSchema>;

export const pendingMerchantSignupsResponseSchema = z
  .object({
    items: z.array(
      z
        .object({
          tenantId: z.string().uuid(),
          tenantName: z.string().min(1).max(120),
          createdAt: z.string().datetime({ offset: true }),
        })
        .strict(),
    ),
  })
  .strict();
export type PendingMerchantSignupsResponse = z.infer<typeof pendingMerchantSignupsResponseSchema>;
