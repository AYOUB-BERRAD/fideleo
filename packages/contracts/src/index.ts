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
