import { z } from 'zod';

const decimalIntegerSchema = z.string().regex(/^-?(?:0|[1-9]\d*)$/u);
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
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(['ACTIVE', 'SUSPENDED']),
    locale: z.string(),
    brandConfiguration: tenantBrandConfigurationSchema,
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    suspendedAt: z.string().datetime({ offset: true }).nullable(),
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
    status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one store field is required.');

export type UpdateStoreRequest = z.infer<typeof updateStoreRequestSchema>;

export const storeResponseSchema = z
  .object({
    id: z.string().uuid(),
    tenantId: z.string().uuid(),
    name: z.string(),
    code: z.string(),
    timezone: z.string(),
    status: z.enum(['ACTIVE', 'SUSPENDED']),
    hours: weeklyHoursSchema,
    brandOverride: tenantBrandConfigurationSchema.nullable(),
    brandConfiguration: tenantBrandConfigurationSchema,
    brandSource: z.enum(['TENANT', 'STORE']),
    version: z.string().regex(/^[1-9]\d*$/u),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    suspendedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type StoreResponse = z.infer<typeof storeResponseSchema>;

export function parseCreateStoreRequest(value: unknown): CreateStoreRequest {
  return createStoreRequestSchema.parse(value);
}

export function parseUpdateStoreRequest(value: unknown): UpdateStoreRequest {
  return updateStoreRequestSchema.parse(value);
}

export const domainEventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  type: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  tenantId: z.string().uuid().nullable(),
  aggregateType: z.string().min(1),
  aggregateId: z.string().uuid(),
  aggregateVersion: decimalIntegerSchema,
  occurredAt: z.string().datetime({ offset: true }),
  recordedAt: z.string().datetime({ offset: true }),
  correlationId: z.string().uuid(),
  causationId: z.string().uuid().nullable(),
  actorRef: z.string().min(1),
  payload: z.record(z.unknown()),
});

export type DomainEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> = Omit<
  z.infer<typeof domainEventEnvelopeSchema>,
  'payload'
> & { payload: TPayload };

export type LoyaltyUnit = 'POINTS' | 'VISITS';
// Integer amounts cross JSON boundaries as decimal strings; never monetary values.
export type Quantity = z.infer<typeof decimalIntegerSchema>;

export function parseDomainEvent(value: unknown): DomainEvent {
  return domainEventEnvelopeSchema.parse(value);
}
