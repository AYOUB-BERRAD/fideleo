import { z } from 'zod';

/** Import d'une liste de clients à inviter (FID-107, ADR-025). */

/** Plus grand nombre de contacts par requête ; l'écran envoie un long fichier en plusieurs fois. */
export const customerContactsPerImport = 500;
export const customerContactNameLimit = 80;
export const customerContactStatuses = ['PENDING', 'INVITED', 'OPTED_OUT'] as const;
export type CustomerContactStatus = (typeof customerContactStatuses)[number];

/**
 * Attestation du commerçant, affichée avant chaque import. Changer le texte impose une nouvelle
 * version : la version acceptée est gardée avec l'import.
 */
export const customerContactAttestation = Object.freeze({
  version: 'customer-import-v1',
  text: 'Je confirme que ces clients m’ont donné eux-mêmes leur numéro lors d’un achat ou d’un service chez moi, que j’ai le droit de les contacter, et que je n’inviterai plus ceux qui refusent.',
});

/**
 * Téléphone au format international (+212612345678), ou null s'il est illisible. Accepte les
 * écritures marocaines courantes, dont le zéro initial effacé par Excel (612345678).
 */
export function normalizeContactPhone(value: string): string | null {
  // Chiffres arabes (٠-٩, ۰-۹) puis séparateurs usuels, espaces insécables et marques de sens.
  const western = value.replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, (digit) =>
    String(digit.codePointAt(0)! & 0xf),
  );
  let digits = western.replace(/[\s.\-/\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '');
  digits = digits.replace(/^(\+|00)(\d{1,3})\(0\)/u, '$1$2').replace(/[()]/gu, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  if (/^0[5-8]\d{8}$/u.test(digits)) digits = `+212${digits.slice(1)}`;
  else if (/^[5-8]\d{8}$/u.test(digits)) digits = `+212${digits}`;
  else if (/^2120?[5-8]\d{8}$/u.test(digits)) digits = `+${digits}`;
  digits = digits.replace(/^\+2120/u, '+212');
  if (digits.startsWith('+212')) return /^\+212[5-8]\d{8}$/u.test(digits) ? digits : null;
  return /^\+[1-9]\d{7,14}$/u.test(digits) ? digits : null;
}

/** Nom sur une ligne, sans caractère de contrôle, coupé à 80 caractères ; null s'il est vide. */
export function normalizeContactName(value: string | null | undefined): string | null {
  const name = (value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return name ? [...name].slice(0, customerContactNameLimit).join('').trim() : null;
}

export const importCustomerContactsRequestSchema = z
  .object({
    attestationVersion: z.literal(customerContactAttestation.version),
    contacts: z
      .array(
        z
          .object({
            name: z.string().max(400).nullable(),
            phone: z.string().min(1).max(60),
          })
          .strict()
          .transform((contact, context) => {
            const phone = normalizeContactPhone(contact.phone);
            if (!phone) {
              context.addIssue({ code: 'custom', path: ['phone'], message: 'Invalid phone.' });
              return z.NEVER;
            }
            return { name: normalizeContactName(contact.name), phone };
          }),
      )
      .min(1)
      .max(customerContactsPerImport),
  })
  .strict();
export type ImportCustomerContactsRequest = z.infer<typeof importCustomerContactsRequestSchema>;

export const updateCustomerContactRequestSchema = z
  .object({ status: z.enum(customerContactStatuses) })
  .strict();

const count = z.number().int().nonnegative();
const instant = z.iso.datetime({ offset: true });

export const customerContactSchema = z
  .object({
    id: z.guid(),
    name: z.string().nullable(),
    phone: z.string(),
    status: z.enum(customerContactStatuses),
    importedAt: instant,
    invitedAt: instant.nullable(),
    /** Suppression automatique ; null pour une opposition, gardée sans limite. */
    expiresAt: instant.nullable(),
  })
  .strict();
export type CustomerContact = z.infer<typeof customerContactSchema>;

export const customerContactsResponseSchema = z
  .object({
    tenantId: z.guid(),
    /** false : l'import et les invitations sont fermés sur ce serveur. */
    enabled: z.boolean(),
    counts: z.object({ pending: count, invited: count, optedOut: count }).strict(),
    items: z.array(customerContactSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type CustomerContactsResponse = z.infer<typeof customerContactsResponseSchema>;

export const importCustomerContactsResponseSchema = z
  .object({
    added: count,
    /** Déjà dans la liste du commerce, ou répétés dans la demande. */
    alreadyKnown: count,
    /** Personnes qui ont refusé : jamais ajoutées de nouveau. */
    optedOut: count,
  })
  .strict();
export type ImportCustomerContactsResponse = z.infer<typeof importCustomerContactsResponseSchema>;
