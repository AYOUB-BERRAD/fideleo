import { z } from 'zod';
import { isoDateTime } from './scalars';

const instant = isoDateTime();
const uuid = z.guid();
const text = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
export const customer360PageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().min(1).max(4096).optional(),
  })
  .strict();
export const customer360ListQuerySchema = customer360PageQuerySchema
  .extend({
    status: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']).optional(),
    // Exact verified email or Membership UUID, never a global Customer lookup.
    search: z.string().trim().min(3).max(254).optional(),
  })
  .strict();
export const createCustomerNoteSchema = z.object({ body: text }).strict();
export const editCustomerNoteSchema = createCustomerNoteSchema
  .extend({
    expectedRevision: z.number().int().min(1).max(2147483646),
  })
  .strict();
export const customer360FreshnessSchema = z
  .object({
    asOf: instant,
    sourceAsOf: instant.nullable(),
    status: z.enum(['CURRENT', 'STALE', 'UNAVAILABLE']),
  })
  .strict();
export const customer360ProfileSchema = z
  .object({
    membershipId: uuid,
    status: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
    customerStatus: z.enum(['ACTIVE', 'CLOSED']),
    verifiedEmail: z.string().nullable(),
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const customer360ListSchema = z
  .object({
    items: z.array(customer360ProfileSchema),
    nextCursor: z.string().nullable(),
    asOf: instant,
    access: z.enum(['MINIMAL', 'CRM']),
  })
  .strict();
export const customerNoteSchema = z
  .object({
    id: uuid,
    membershipId: uuid,
    authorStaffMembershipId: uuid,
    updatedByStaffMembershipId: uuid,
    body: z.string(),
    revision: z.number().int(),
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const customerNotePageSchema = z
  .object({
    items: z.array(customerNoteSchema),
    nextCursor: z.string().nullable(),
    asOf: instant,
  })
  .strict();
export const customer360TimelineKinds = [
  'MEMBERSHIP_JOINED',
  'LOYALTY_CREDIT',
  'LOYALTY_DEBIT',
  'CONSENT_GRANTED',
  'CONSENT_DENIED',
  'TIER_ASSIGNED',
  'REWARD_GRANTED',
] as const;
export const customer360TimelineSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.string(),
          kind: z.enum(customer360TimelineKinds),
          occurredAt: instant,
          quantity: z.string().nullable(),
        })
        .strict(),
    ),
    nextCursor: z.string().nullable(),
    asOf: instant,
  })
  .strict();
export const customer360DetailSchema = z
  .object({
    profile: customer360ProfileSchema,
    access: z.enum(['MINIMAL', 'CRM']),
    freshness: customer360FreshnessSchema,
    loyalty: z
      .object({
        unit: z.enum(['POINTS', 'VISITS']),
        balance: z.string(),
        available: z.string(),
        debt: z.string(),
        activeHolds: z.string(),
        freshness: customer360FreshnessSchema,
      })
      .strict()
      .nullable(),
    consent: z
      .object({
        decision: z.enum(['GRANTED', 'DENIED']).nullable(),
        decidedAt: instant.nullable(),
        freshness: customer360FreshnessSchema,
      })
      .strict()
      .nullable(),
    engagement: z
      .object({
        freshness: customer360FreshnessSchema,
        tier: z
          .object({
            name: z.string().nullable(),
            nextName: z.string().nullable(),
            qualifyingUnits: z.string(),
            unitsToNext: z.string().nullable(),
            history: z
              .array(
                z
                  .object({
                    id: uuid,
                    name: z.string(),
                    startsAt: instant,
                    endsAt: instant.nullable(),
                    qualifyingUnits: z.string(),
                  })
                  .strict(),
              )
              .max(20),
            historyTruncated: z.boolean(),
          })
          .strict()
          .nullable(),
        challenges: z.array(
          z
            .object({
              id: uuid,
              name: z.string(),
              progress: z.string(),
              target: z.string(),
              completedAt: instant.nullable(),
              disqualifiedAt: instant.nullable(),
            })
            .strict(),
        ),
        streaks: z.array(
          z
            .object({
              id: uuid,
              name: z.string(),
              consecutiveSuccesses: z.number(),
              targetPeriods: z.number(),
              timezone: z.string(),
            })
            .strict(),
        ),
      })
      .strict()
      .nullable(),
    /** Repère H1 (ADR-010) : null hors CRM, pour une adhésion ou un compte qui n'est pas actif. */
    departureRisk: z
      .object({
        version: z.literal('H1'),
        level: z.enum(['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH']),
        score: z.number().int().min(0).max(100).nullable(),
        factors: z
          .object({
            memberDays: z.number().int().nonnegative(),
            totalVisits: z.number().int().nonnegative(),
            daysSinceLastVisit: z.number().int().nonnegative().nullable(),
            visitsLast30Days: z.number().int().nonnegative(),
            visitsPrevious30Days: z.number().int().nonnegative(),
          })
          .strict(),
        asOf: instant,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type Customer360ListQuery = z.infer<typeof customer360ListQuerySchema>;
export type Customer360PageQuery = z.infer<typeof customer360PageQuerySchema>;
export type Customer360Profile = z.infer<typeof customer360ProfileSchema>;
export type Customer360List = z.infer<typeof customer360ListSchema>;
export type Customer360Detail = z.infer<typeof customer360DetailSchema>;
export type Customer360Timeline = z.infer<typeof customer360TimelineSchema>;
export type CustomerNote = z.infer<typeof customerNoteSchema>;
export type CustomerNotePage = z.infer<typeof customerNotePageSchema>;
