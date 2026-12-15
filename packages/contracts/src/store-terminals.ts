import { z } from 'zod';

/** Caisses activées par lien ou code (FID-80, ADR-015). */
export const storeTerminalActivationTokenPattern = '^[A-Za-z0-9_-]{43}$';
export const storeTerminalCredentialPattern = '^fdt_[A-Za-z0-9_-]{43}$';
export const storeTerminalActivationCodePattern = '^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$';

const createStoreTerminalRequestSchema = z
  .object({ label: z.string().trim().min(1).max(60) })
  .strict();
export type CreateStoreTerminalRequest = z.infer<typeof createStoreTerminalRequestSchema>;

export function parseCreateStoreTerminalRequest(value: unknown): CreateStoreTerminalRequest {
  return createStoreTerminalRequestSchema.parse(value);
}

export const storeTerminalSchema = z
  .object({
    id: z.string().uuid(),
    storeId: z.string().uuid(),
    label: z.string().min(1).max(60),
    status: z.enum(['PENDING', 'EXPIRED', 'ACTIVE', 'REVOKED']),
    activationExpiresAt: z.string().datetime({ offset: true }).nullable(),
    createdAt: z.string().datetime({ offset: true }),
    activatedAt: z.string().datetime({ offset: true }).nullable(),
    lastSeenAt: z.string().datetime({ offset: true }).nullable(),
    revokedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
export type StoreTerminalResponse = z.infer<typeof storeTerminalSchema>;

export const storeTerminalListSchema = z.object({ items: z.array(storeTerminalSchema) }).strict();
export type StoreTerminalListResponse = z.infer<typeof storeTerminalListSchema>;

export const createdStoreTerminalSchema = z
  .object({
    terminal: storeTerminalSchema,
    activationToken: z.string().regex(new RegExp(storeTerminalActivationTokenPattern, 'u')),
    activationCode: z.string().regex(new RegExp(storeTerminalActivationCodePattern, 'u')),
    activationExpiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type CreatedStoreTerminalResponse = z.infer<typeof createdStoreTerminalSchema>;

export const storeTerminalRevocationSchema = z.object({ revoked: z.boolean() }).strict();
export type StoreTerminalRevocationResponse = z.infer<typeof storeTerminalRevocationSchema>;

const storeTerminalActivationRequestSchema = z.union([
  z
    .object({
      activationToken: z.string().regex(new RegExp(storeTerminalActivationTokenPattern, 'u')),
    })
    .strict(),
  // Saisie manuelle : casse, espaces et tirets sont normalisés par le serveur.
  z.object({ activationCode: z.string().min(8).max(32) }).strict(),
]);
export type StoreTerminalActivationRequest = z.infer<typeof storeTerminalActivationRequestSchema>;

export function parseStoreTerminalActivationRequest(
  value: unknown,
): StoreTerminalActivationRequest {
  return storeTerminalActivationRequestSchema.parse(value);
}

export const storeTerminalActivationSchema = z
  .object({
    credential: z.string().regex(new RegExp(storeTerminalCredentialPattern, 'u')),
    terminalId: z.string().uuid(),
    tenantId: z.string().uuid(),
    storeId: z.string().uuid(),
    label: z.string().min(1).max(60),
    tenantName: z.string().min(1),
    storeName: z.string().min(1),
    activatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type StoreTerminalActivationResponse = z.infer<typeof storeTerminalActivationSchema>;
