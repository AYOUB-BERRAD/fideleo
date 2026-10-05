import { z } from 'zod';
import { segmentDefinitionSchema } from './segments';
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const instant = z
  .string()
  .datetime({ offset: true })
  .refine((value) => {
    const date = new Date(value);
    return (
      Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999
    );
  })
  .transform((value) => new Date(value).toISOString());
const shortText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
export const campaignContentSchema = z
  .object({
    subject: shortText(160),
    body: z
      .string()
      .trim()
      .min(1)
      .max(10000)
      .refine((value) => !/(?![\t\n])[\p{Cc}\p{Cf}]/u.test(value)),
  })
  .strict();
export const saveCampaignSchema = z
  .object({
    name: shortText(80),
    channel: z.literal('EMAIL'),
    content: campaignContentSchema,
    segmentId: uuid,
    segmentVersion: z.number().int().min(1).max(2147483647),
    scheduledAt: instant.nullable(),
  })
  .strict();
export const campaignActionSchema = z.object({}).strict();
export const campaignPageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    after: uuid.optional(),
  })
  .strict();
export const campaignSchema = saveCampaignSchema
  .extend({
    accessContext: z.string().regex(/^[a-f0-9]{64}$/u),
    id: uuid,
    revision: z.number().int().positive(),
    version: z.number().int().positive(),
    status: z.enum(['DRAFT', 'APPROVED', 'SCHEDULED', 'PREPARED', 'PAUSED']),
    definition: segmentDefinitionSchema,
    delivery: z.literal('NOT_CONFIGURED'),
    approvedAt: instant.nullable(),
    audienceAsOf: instant.nullable(),
    audienceCount: z.number().int().nonnegative().nullable(),
    preparedAt: instant.nullable(),
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const campaignListSchema = z
  .object({
    accessContext: z.string().regex(/^[a-f0-9]{64}$/u),
    items: z.array(campaignSchema),
    nextAfter: uuid.nullable(),
    asOf: instant,
  })
  .strict();
export const campaignPreviewSchema = z
  .object({
    content: campaignContentSchema,
    channel: z.literal('EMAIL'),
    accessContext: z.string().regex(/^[a-f0-9]{64}$/u),
    totalCandidates: z.number().int().nonnegative(),
    asOf: instant,
    delivery: z.literal('NOT_CONFIGURED'),
  })
  .strict();
export type SaveCampaign = z.infer<typeof saveCampaignSchema>;
export type Campaign = z.infer<typeof campaignSchema>;
export type CampaignList = z.infer<typeof campaignListSchema>;
export type CampaignPreview = z.infer<typeof campaignPreviewSchema>;
