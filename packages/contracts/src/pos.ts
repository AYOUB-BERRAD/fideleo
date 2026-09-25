import { z } from 'zod';
import { iso4217CurrencySchema, postgresPositiveBigintSchema } from './scalars';

export const posEventTypesV1 = ['SaleObserved', 'VisitObserved', 'SaleReversed'] as const;

export const posExternalReferencePattern =
  '^(?!\\s)(?![\\s\\S]*\\s$)(?![\\s\\S]*[\\u0000-\\u001F\\u007F-\\u009F])[\\s\\S]+$';

export const posExternalReferenceSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(
    new RegExp(posExternalReferencePattern, 'u'),
    'External references must not have outer whitespace or control characters.',
  );

const posEventBaseShape = {
  schemaVersion: z.literal(1),
  eventId: posExternalReferenceSchema,
  externalStoreRef: posExternalReferenceSchema,
  occurredAt: z.string().datetime({ offset: true }),
} as const;

export const saleObservedPayloadV1Schema = z
  .object({
    saleRef: posExternalReferenceSchema,
    externalMemberRef: posExternalReferenceSchema.optional(),
    amountMinor: postgresPositiveBigintSchema,
    currency: iso4217CurrencySchema,
  })
  .strict();

export const visitObservedPayloadV1Schema = z
  .object({
    visitRef: posExternalReferenceSchema,
    externalMemberRef: posExternalReferenceSchema.optional(),
  })
  .strict();

export const saleReversedPayloadV1Schema = z
  .object({
    reversalRef: posExternalReferenceSchema,
    originalSaleRef: posExternalReferenceSchema,
    externalMemberRef: posExternalReferenceSchema.optional(),
    reversedMinor: postgresPositiveBigintSchema,
    currency: iso4217CurrencySchema,
  })
  .strict();

export const saleObservedV1Schema = z
  .object({
    ...posEventBaseShape,
    type: z.literal('SaleObserved'),
    payload: saleObservedPayloadV1Schema,
  })
  .strict();

export const visitObservedV1Schema = z
  .object({
    ...posEventBaseShape,
    type: z.literal('VisitObserved'),
    payload: visitObservedPayloadV1Schema,
  })
  .strict();

export const saleReversedV1Schema = z
  .object({
    ...posEventBaseShape,
    type: z.literal('SaleReversed'),
    payload: saleReversedPayloadV1Schema,
  })
  .strict();

export const posEventV1Schema = z.discriminatedUnion('type', [
  saleObservedV1Schema,
  visitObservedV1Schema,
  saleReversedV1Schema,
]);

export type SaleObservedV1 = z.infer<typeof saleObservedV1Schema>;
export type VisitObservedV1 = z.infer<typeof visitObservedV1Schema>;
export type SaleReversedV1 = z.infer<typeof saleReversedV1Schema>;
export type PosEventV1 = z.infer<typeof posEventV1Schema>;

export const posWebhookAcceptedResponseSchema = z
  .object({
    inboxId: z.string().uuid(),
    status: z.enum(['RECEIVED', 'DUPLICATE', 'QUARANTINED']),
  })
  .strict();

export type PosWebhookAcceptedResponse = z.infer<typeof posWebhookAcceptedResponseSchema>;

export function parsePosEventV1(value: unknown): PosEventV1 {
  return posEventV1Schema.parse(value);
}
