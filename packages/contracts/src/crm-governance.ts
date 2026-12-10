import { z } from 'zod';
import { isoDateTime } from './scalars';
const uuid = z.guid();
const instant = isoDateTime();
export const crmAuditKinds = [
  'CRM_LIST',
  'CRM_PROFILE',
  'CRM_TIMELINE',
  'CRM_NOTES',
  'SEGMENT_PREVIEW',
  'NOTE_CREATED',
  'NOTE_UPDATED',
  'EXPORT_REQUESTED',
  'EXPORT_PREPARED',
  'EXPORT_FAILED',
  'EXPORT_DOWNLOADED',
] as const;
export const createCrmExportSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('MEMBERSHIP'), membershipId: uuid }).strict(),
  z
    .object({
      source: z.literal('SEGMENT'),
      segmentId: uuid,
      segmentVersion: z.number().int().positive().max(2147483647),
    })
    .strict(),
]);
export const crmPageQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().min(1).max(2048).optional(),
    kind: z.enum(crmAuditKinds).optional(),
  })
  .strict();
export const crmExportJobSchema = z
  .object({
    id: uuid,
    requestedBy: uuid,
    source: createCrmExportSchema,
    status: z.enum(['QUEUED', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED']),
    createdAt: instant,
    expiresAt: instant,
    preparedAt: instant.nullable(),
    preparedCount: z.number().int().nonnegative().nullable(),
    failureCode: z
      .enum(['ACCESS_CHANGED', 'SOURCE_UNAVAILABLE', 'LIMIT_EXCEEDED', 'PREPARATION_FAILED'])
      .nullable(),
    fields: z.array(z.enum(['membershipId', 'status', 'joinedAt', 'verifiedEmail'])),
    canDownload: z.boolean(),
  })
  .strict();
export const crmExportListSchema = z
  .object({ items: z.array(crmExportJobSchema), nextCursor: z.string().nullable(), asOf: instant })
  .strict();
export const crmAuditEventSchema = z
  .object({
    id: uuid,
    staffMembershipId: uuid,
    kind: z.enum(crmAuditKinds),
    membershipId: uuid.nullable(),
    exportId: uuid.nullable(),
    itemCount: z.number().int().nullable(),
    requestId: uuid,
    occurredAt: instant,
  })
  .strict();
export const crmAuditPageSchema = z
  .object({ items: z.array(crmAuditEventSchema), nextCursor: z.string().nullable(), asOf: instant })
  .strict();
export const crmExportDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    exportId: uuid,
    asOf: instant,
    preparedAt: instant,
    source: createCrmExportSchema,
    fields: crmExportJobSchema.shape.fields,
    items: z
      .array(
        z
          .object({
            membershipId: uuid,
            status: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
            joinedAt: instant,
            verifiedEmail: z.string().nullable().optional(),
          })
          .strict(),
      )
      .max(10000),
  })
  .strict();
export const crmPolicySchema = z
  .object({
    exportAccessSeconds: z.number().int(),
    maxRows: z.number().int(),
    maxBytes: z.number().int(),
    filePersistence: z.literal(false),
    automaticDeletion: z.literal(false),
    retentionStatus: z.literal('PENDING_REVIEW'),
    retentionDays: z
      .object({
        notes: z.number().int().positive().nullable(),
        noteRevisions: z.number().int().positive().nullable(),
        audit: z.number().int().positive().nullable(),
        exportMetadata: z.number().int().positive().nullable(),
      })
      .strict(),
    canReadAudit: z.boolean(),
  })
  .strict();
export type CreateCrmExport = z.infer<typeof createCrmExportSchema>;
export type CrmExportJob = z.infer<typeof crmExportJobSchema>;
export type CrmExportDocument = z.infer<typeof crmExportDocumentSchema>;
export type CrmAuditEvent = z.infer<typeof crmAuditEventSchema>;
export type CrmPolicy = z.infer<typeof crmPolicySchema>;
