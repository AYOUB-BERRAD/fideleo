import { z } from 'zod';

/** Code de carte Wallet (FID-78, ADR-014) : préfixe versionné et 128 bits en base32. */
export const walletCardCodePattern = '^FDC1-[A-Z2-7]{26}$';

export const customerWalletCardSchema = z
  .object({
    code: z.string().regex(new RegExp(walletCardCodePattern, 'u')),
    issuedAt: z.string().datetime({ offset: true }),
    /** Lien « Ajouter à Google Wallet », null tant que Google Wallet n'est pas configuré. */
    googleWalletSaveUrl: z
      .string()
      .url()
      .startsWith('https://pay.google.com/gp/v/save/')
      .max(16_384)
      .nullable(),
    /**
     * Lien « Ajouter à Apple Wallet » chez Passinstance (FID-91), null tant qu'Apple Wallet n'est
     * pas configuré. Facultatif pour rester compatible avec le contrat v1.
     */
    appleWalletSaveUrl: z
      .string()
      .url()
      .regex(/^https:\/\/(?:[A-Za-z0-9-]+\.)*passinstance\.com\//u)
      .max(2_048)
      .nullable()
      .optional(),
  })
  .strict();
export type CustomerWalletCardResponse = z.infer<typeof customerWalletCardSchema>;

export const customerWalletCardRevocationSchema = z
  .object({ revokedCount: z.number().int().min(0) })
  .strict();
export type CustomerWalletCardRevocationResponse = z.infer<
  typeof customerWalletCardRevocationSchema
>;

const businessWalletCardResolutionRequestSchema = z
  .object({
    // Saisie manuelle tolérée : espaces autour et minuscules sont normalisés.
    code: z.string().trim().toUpperCase().regex(new RegExp(walletCardCodePattern, 'u')),
    tenantId: z.string().uuid(),
    storeId: z.string().uuid(),
  })
  .strict();
export type BusinessWalletCardResolutionRequest = z.infer<
  typeof businessWalletCardResolutionRequestSchema
>;

export function parseBusinessWalletCardResolutionRequest(
  value: unknown,
): BusinessWalletCardResolutionRequest {
  return businessWalletCardResolutionRequestSchema.parse(value);
}

export const businessWalletCardResolutionSchema = z
  .object({
    resolutionId: z.string().uuid(),
    membershipId: z.string().uuid(),
    membershipStatus: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type BusinessWalletCardResolutionResponse = z.infer<
  typeof businessWalletCardResolutionSchema
>;
