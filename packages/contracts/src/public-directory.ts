import { z } from 'zod';
import { isoDateTime } from './scalars';
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/\p{Cc}/u.test(v));
export const directoryCategorySchema = z.enum(['FOOD', 'RETAIL', 'BEAUTY', 'SERVICES', 'OTHER']);
const directoryStoreFieldsSchema = z
  .object({
    published: z.boolean(),
    category: directoryCategorySchema,
    city: text(80),
    address: text(240),
    benefits: text(500),
    latitude: z.number().finite().min(-90).max(90).nullable(),
    longitude: z.number().finite().min(-180).max(180).nullable(),
    visibility: z.enum(['ALWAYS', 'OPEN_ONLY']),
  })
  .strict();
export const directoryStoreInputSchema = directoryStoreFieldsSchema.refine(
  (v) => (v.latitude === null) === (v.longitude === null),
);
export type DirectoryStoreInput = z.infer<typeof directoryStoreInputSchema>;
export const directorySearchSchema = z
  .object({
    query: z.string().trim().max(120).default(''),
    city: z.string().trim().max(80).default(''),
    category: directoryCategorySchema.optional(),
    tenantId: z.guid().optional(),
    nearby: z
      .object({
        latitude: z.number().finite().min(-90).max(90),
        longitude: z.number().finite().min(-180).max(180),
        radiusKm: z.number().min(1).max(200),
        consent: z.literal(true),
      })
      .strict()
      .optional(),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().max(2048).optional(),
  })
  .strict();
export type DirectorySearch = z.infer<typeof directorySearchSchema>;
export const publicStoreSchema = directoryStoreFieldsSchema
  .omit({ published: true, visibility: true })
  .extend({
    id: z.guid(),
    tenantId: z.guid(),
    tenantName: z.string(),
    name: z.string(),
    timezone: z.string(),
    hours: z.record(
      z.string(),
      z.array(z.object({ opensAt: z.string(), closesAt: z.string() }).strict()),
    ),
    isOpen: z.boolean(),
    distanceKm: z.number().nullable(),
    program: z
      .object({
        id: z.guid(),
        name: z.string(),
        version: z.number().int(),
        mode: z.enum(['POINTS', 'VISITS']),
      })
      .strict(),
  })
  .strict();
export type PublicStore = z.infer<typeof publicStoreSchema>;
export const publicDirectoryPageSchema = z
  .object({
    items: z.array(publicStoreSchema),
    nextCursor: z.string().nullable(),
    asOf: isoDateTime({ offset: false }),
  })
  .strict();
export type PublicDirectoryPage = z.infer<typeof publicDirectoryPageSchema>;
export const directorySettingsSchema = z
  .object({
    published: z.boolean(),
    version: z.number().int().min(0),
    stores: z.array(
      z
        .object({
          id: z.guid(),
          name: z.string(),
          status: z.enum(['ACTIVE', 'SUSPENDED']),
          version: z.number().int().min(0),
          publication: directoryStoreInputSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type DirectorySettings = z.infer<typeof directorySettingsSchema>;
export const directoryTenantSaveSchema = z
  .object({ version: z.number().int().min(0).max(2147483646), published: z.boolean() })
  .strict();
export const directoryStoreSaveSchema = z
  .object({
    version: z.number().int().min(0).max(2147483646),
    publication: directoryStoreInputSchema,
  })
  .strict();
