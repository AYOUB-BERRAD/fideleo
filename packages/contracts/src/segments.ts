import { z } from 'zod';
import { customer360FreshnessSchema } from './customer-360';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const statuses = z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']);
const days = z.number().int().min(1).max(3650);
const instant = z
  .string()
  .datetime({ offset: true })
  .refine((value) => {
    const date = new Date(value);
    return (
      Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999
    );
  }, 'Invalid supported instant.');
export const segmentRuleSchema = z.discriminatedUnion('field', [
  z.object({ field: z.literal('status'), values: z.array(statuses).min(1).max(3) }).strict(),
  z.object({ field: z.literal('joinedAt'), from: instant, to: instant }).strict(),
  z.object({ field: z.literal('recency'), days, mode: z.enum(['WITHIN', 'NOT_WITHIN']) }).strict(),
  z
    .object({
      field: z.literal('frequency'),
      days,
      min: z.number().int().min(0).max(1000000),
      max: z.number().int().min(0).max(1000000),
    })
    .strict(),
  z.object({ field: z.literal('tier'), tierDefinitionId: uuid.nullable() }).strict(),
  z
    .object({
      field: z.literal('consent'),
      values: z
        .array(z.enum(['GRANTED', 'DENIED', 'UNSET']))
        .min(1)
        .max(3),
    })
    .strict(),
]);
export const segmentDefinitionSchema = z
  .object({
    version: z.literal(1),
    storeIds: z.array(uuid).min(1).max(50).nullable(),
    rules: z.array(segmentRuleSchema).max(6),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.storeIds && new Set(value.storeIds).size !== value.storeIds.length)
      context.addIssue({ code: 'custom', path: ['storeIds'], message: 'Duplicate store.' });
    if (new Set(value.rules.map((rule) => rule.field)).size !== value.rules.length)
      context.addIssue({ code: 'custom', path: ['rules'], message: 'Duplicate field.' });
    for (const [index, rule] of value.rules.entries()) {
      if (
        (rule.field === 'joinedAt' && Date.parse(rule.from) > Date.parse(rule.to)) ||
        (rule.field === 'frequency' && rule.min > rule.max)
      )
        context.addIssue({ code: 'custom', path: ['rules', index], message: 'Invalid interval.' });
    }
  })
  .transform((value) => ({
    ...value,
    storeIds: value.storeIds?.slice().sort() ?? null,
    rules: value.rules
      .map((rule) =>
        'values' in rule
          ? { ...rule, values: [...new Set(rule.values)].sort() }
          : rule.field === 'joinedAt'
            ? {
                ...rule,
                from: new Date(rule.from).toISOString(),
                to: new Date(rule.to).toISOString(),
              }
            : rule,
      )
      .sort((a, b) => a.field.localeCompare(b.field)) as z.infer<typeof segmentRuleSchema>[],
  }));
export const saveSegmentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value)),
    definition: segmentDefinitionSchema,
  })
  .strict();
export const segmentPageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().min(1).max(4096).optional(),
  })
  .strict();
export const segmentPreviewQuerySchema = z
  .object({
    definition: segmentDefinitionSchema,
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().min(1).max(4096).optional(),
  })
  .strict();
export const segmentSchema = z
  .object({
    id: uuid,
    name: z.string(),
    version: z.number().int().positive(),
    definition: segmentDefinitionSchema,
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const segmentListSchema = z
  .object({
    items: z.array(segmentSchema),
    nextCursor: z.string().nullable(),
    asOf: instant,
  })
  .strict();
export const segmentCapabilitiesSchema = z
  .object({
    access: z.enum(['CRM', 'MINIMAL', 'AGGREGATE']),
    allStores: z.boolean(),
    stores: z.array(z.object({ id: uuid, name: z.string() }).strict()),
    tierDefinitions: z.array(z.object({ id: uuid, name: z.string() }).strict()),
    canFilterTenantFacts: z.boolean(),
  })
  .strict();
export const segmentPreviewSchema = z
  .object({
    access: z.enum(['CRM', 'MINIMAL', 'AGGREGATE']),
    items: z.array(
      z
        .object({
          membershipId: uuid,
          status: statuses,
          customerStatus: z.enum(['ACTIVE', 'CLOSED']),
          joinedAt: instant,
        })
        .strict(),
    ),
    total: z.number().int().nonnegative().nullable(),
    totalKind: z.enum(['EXACT', 'UNAVAILABLE']),
    nextCursor: z.string().nullable(),
    freshness: customer360FreshnessSchema,
    attachmentDays: z.literal(365),
    windowAsOf: instant,
    storeIds: z.array(uuid).nullable(),
  })
  .strict();
export type SegmentDefinition = z.infer<typeof segmentDefinitionSchema>;
export type SegmentRule = z.infer<typeof segmentRuleSchema>;
export type SaveSegment = z.infer<typeof saveSegmentSchema>;
export type Segment = z.infer<typeof segmentSchema>;
export type SegmentList = z.infer<typeof segmentListSchema>;
export type SegmentPreview = z.infer<typeof segmentPreviewSchema>;
export type SegmentCapabilities = z.infer<typeof segmentCapabilitiesSchema>;
