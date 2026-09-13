import { z } from 'zod';

const decimalIntegerSchema = z.string().regex(/^-?(?:0|[1-9]\d*)$/u);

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
