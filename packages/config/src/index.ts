import { z } from 'zod';

const connectionUrl = (protocols: readonly string[]) =>
  z
    .string()
    .url()
    .refine((value) => protocols.some((protocol) => value.startsWith(`${protocol}:`)), {
      message: `Expected protocol ${protocols.join(' or ')}`,
    });

const commonEnvironmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: connectionUrl(['postgresql', 'postgres']),
  REDIS_URL: connectionUrl(['redis', 'rediss']),
});

const workerEnvironmentSchema = commonEnvironmentSchema.extend({
  DATABASE_WORKER_URL: connectionUrl(['postgresql', 'postgres']),
  OUTBOX_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  OUTBOX_LEASE_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  OUTBOX_VISIBILITY_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(300_000),
  OUTBOX_RETRY_DELAY_MS: z.coerce.number().int().min(0).max(86_400_000).default(5_000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  EXPIRATION_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  EXPIRATION_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  POS_INBOX_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  POS_INBOX_LEASE_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  POS_INBOX_RETRY_MS: z.coerce.number().int().min(100).max(86_400_000).default(5_000),
  POS_INBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TIER_REEVALUATION_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  TIER_REEVALUATION_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  COMMUNICATION_DELIVERY_LEASE_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  COMMUNICATION_DELIVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
});

const apiEnvironmentSchema = commonEnvironmentSchema.extend({
  /**
   * Interface d'écoute. Par défaut la boucle locale ; dans un conteneur, `0.0.0.0` sur un réseau
   * interne, derrière le proxy (FID-99).
   */
  HOST: z.union([z.ipv4(), z.ipv6()]).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  /** Nombre maximal de connexions PostgreSQL ouvertes par un processus API (FID-99). */
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(200).default(20),
  /**
   * Secret qui permet de redonner au client la même carte Wallet quand il rescanne l'affiche
   * (ADR-014 §10). Sans lui, chaque demande renouvelle la carte. Obligatoire en production ; le
   * changer renouvelle les cartes à la prochaine demande de chaque client.
   */
  WALLET_CARD_CODE_SECRET: z.string().min(32).max(1_024).optional(),
  HEALTHCHECK_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(1_500),
  WORKER_HEARTBEAT_MAX_AGE_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(120_000),
  POS_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  POS_WEBHOOK_BODY_LIMIT_BYTES: z.coerce.number().int().min(1_024).max(262_144).default(65_536),
  CRM_CURSOR_SECRET: z.string().min(32).optional(),
  CRM_EXPORT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(600),
  CRM_EXPORT_MAX_ROWS: z.coerce.number().int().min(1).max(10000).default(1000),
  CRM_RETENTION_POLICY_JSON: z.string().max(1024).optional(),
  POS_WEBHOOK_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(120),
  /**
   * FID-83 (ADR-017) : identifiants WorkOS (user_…) des superadmins, séparés par des virgules.
   * Vide ou absent : la console superadmin est fermée à tous.
   */
  FIDELEO_PLATFORM_OPERATORS: z
    .string()
    .max(2_000)
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((subject) => subject.trim())
        .filter((subject) => subject.length > 0),
    )
    .pipe(z.array(z.string().regex(/^user_[A-Za-z0-9]{10,64}$/u)).max(20)),
  /**
   * FID-107 (ADR-025) : import d'une liste de clients et invitations. Fermé par défaut, à ouvrir
   * seulement quand la déclaration CNDP couvre ce traitement.
   */
  CUSTOMER_IMPORT_ENABLED: z
    .enum(['true', 'false', ''])
    .default('false')
    .transform((value) => value === 'true'),
});

const migrationEnvironmentSchema = z.object({
  DATABASE_MIGRATION_URL: connectionUrl(['postgresql', 'postgres']),
});

const workOsEnvironmentSchema = z
  .object({
    WORKOS_API_KEY: z.string().min(1),
    WORKOS_CLIENT_ID: z.string().min(1),
    WORKOS_CUSTOMER_API_KEY: z.string().min(1),
    WORKOS_CUSTOMER_CLIENT_ID: z.string().min(1),
    WORKOS_AUTHKIT_ISSUER: connectionUrl(['https']),
  })
  .refine(
    ({ WORKOS_CLIENT_ID, WORKOS_CUSTOMER_CLIENT_ID }) =>
      WORKOS_CLIENT_ID !== WORKOS_CUSTOMER_CLIENT_ID,
    'Staff and Customer must use distinct WorkOS applications.',
  );

export type ApiEnvironment = z.infer<typeof apiEnvironmentSchema>;
export type RuntimeEnvironment = z.infer<typeof commonEnvironmentSchema>;
export type WorkerEnvironment = z.infer<typeof workerEnvironmentSchema>;
export type MigrationEnvironment = z.infer<typeof migrationEnvironmentSchema>;
export type WorkOsEnvironment = z.infer<typeof workOsEnvironmentSchema>;

export function parseApiEnvironment(
  environment: Record<string, string | undefined>,
): ApiEnvironment {
  const value = apiEnvironmentSchema.parse(environment);
  if (value.NODE_ENV === 'production' && !value.CRM_CURSOR_SECRET)
    throw new Error('CRM_CURSOR_SECRET must be configured in production.');
  if (value.NODE_ENV === 'production' && !value.WALLET_CARD_CODE_SECRET)
    throw new Error('WALLET_CARD_CODE_SECRET must be configured in production.');
  return value;
}

export function parseRuntimeEnvironment(
  environment: Record<string, string | undefined>,
): RuntimeEnvironment {
  return commonEnvironmentSchema.parse(environment);
}

export function parseWorkerEnvironment(
  environment: Record<string, string | undefined>,
): WorkerEnvironment {
  return workerEnvironmentSchema.parse(environment);
}

export function parseMigrationEnvironment(
  environment: Record<string, string | undefined>,
): MigrationEnvironment {
  return migrationEnvironmentSchema.parse(environment);
}

export function parseWorkOsEnvironment(
  environment: Record<string, string | undefined>,
): WorkOsEnvironment {
  return workOsEnvironmentSchema.parse(environment);
}

/**
 * Adresse publique des images de la carte (FID-114) : Apple, Google et Passinstance les lisent
 * depuis Internet. Vide, par exemple en local : la carte garde ses textes, sans image.
 */
export function parseWalletImageOrigin(
  environment: Record<string, string | undefined>,
): string | null {
  const value = (environment.WALLET_IMAGE_ORIGIN ?? '').trim();
  if (value === '') return null;
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/u.test(value))
    throw new Error('WALLET_IMAGE_ORIGIN must be an https origin without a path.');
  return value;
}

const passinstanceKeys = ['PASSINSTANCE_API_KEY', 'PASSINSTANCE_TEMPLATE_ID'] as const;

const passinstanceEnvironmentSchema = z.object({
  PASSINSTANCE_API_KEY: z.string().regex(/^pi_(?:live|test)_[A-Za-z0-9_-]{8,200}$/u),
  PASSINSTANCE_TEMPLATE_ID: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u),
  PASSINSTANCE_API_URL: z
    .string()
    .regex(/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._/-]*)?$/u)
    .default('https://api.passinstance.com/api/v1'),
});

export interface PassinstanceEnvironment {
  apiKey: string;
  templateId: string;
  apiUrl: string;
}

/**
 * Apple Wallet via Passinstance (FID-91, ADR-014 §9) : facultatif. Sans clé ni modèle, la carte
 * Apple reste désactivée ; une configuration partielle est refusée. La clé vient du gestionnaire
 * de secrets, jamais du dépôt, et n'est jamais citée dans une erreur.
 */
export function parsePassinstanceEnvironment(
  environment: Record<string, string | undefined>,
): PassinstanceEnvironment | null {
  const present = passinstanceKeys.filter((key) => (environment[key] ?? '') !== '');
  if (present.length === 0) return null;
  if (present.length !== passinstanceKeys.length)
    throw new Error(`Apple Wallet needs ${passinstanceKeys.join(', ')} together.`);
  const parsed = passinstanceEnvironmentSchema.safeParse({
    ...environment,
    PASSINSTANCE_API_URL: environment.PASSINSTANCE_API_URL || undefined,
  });
  if (!parsed.success)
    throw new Error(
      'Passinstance configuration is invalid (PASSINSTANCE_API_KEY, PASSINSTANCE_TEMPLATE_ID or PASSINSTANCE_API_URL).',
    );
  const { PASSINSTANCE_API_KEY: key, PASSINSTANCE_TEMPLATE_ID: templateId } = parsed.data;
  return {
    apiKey: key,
    templateId,
    apiUrl: parsed.data.PASSINSTANCE_API_URL.replace(/\/+$/u, ''),
  };
}

const googleWalletKeys = [
  'GOOGLE_WALLET_ISSUER_ID',
  'GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64',
  'GOOGLE_WALLET_ORIGINS',
] as const;

const googleWalletEnvironmentSchema = z.object({
  GOOGLE_WALLET_ISSUER_ID: z.string().regex(/^\d{1,32}$/u),
  GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64: z.string().min(1).max(16_384),
  GOOGLE_WALLET_ORIGINS: z.string().min(1).max(1_024),
  GOOGLE_WALLET_LOGO_URL: z
    .string()
    .max(1_024)
    .regex(/^https:\/\/[^\s]+$/u)
    .optional(),
});

const googleServiceAccountKeySchema = z.object({
  client_email: z.string().email(),
  private_key: z.string().regex(/^-----BEGIN [A-Z ]*PRIVATE KEY-----\n/u),
});

export interface GoogleWalletEnvironment {
  issuerId: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
  origins: string[];
  /** Logo par défaut des cartes : GOOGLE_WALLET_LOGO_URL, sinon celui de la première origine. */
  defaultLogoUrl: string;
}

/**
 * Google Wallet (FID-78, ADR-014) : facultatif. Sans aucune variable, la carte reste désactivée ;
 * une configuration partielle est refusée. La clé du compte de service (fichier JSON encodé en
 * base64) vient du gestionnaire de secrets, jamais du dépôt.
 */
export function parseGoogleWalletEnvironment(
  environment: Record<string, string | undefined>,
): GoogleWalletEnvironment | null {
  const present = googleWalletKeys.filter((key) => (environment[key] ?? '') !== '');
  if (present.length === 0) return null;
  if (present.length !== googleWalletKeys.length)
    throw new Error(`Google Wallet needs ${googleWalletKeys.join(', ')} together.`);
  const value = googleWalletEnvironmentSchema.parse({
    ...environment,
    GOOGLE_WALLET_LOGO_URL: environment.GOOGLE_WALLET_LOGO_URL || undefined,
  });
  let key: z.infer<typeof googleServiceAccountKeySchema>;
  try {
    key = googleServiceAccountKeySchema.parse(
      JSON.parse(Buffer.from(value.GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64, 'base64').toString()),
    );
  } catch {
    // Ne jamais citer le contenu : il contient la clé privée.
    throw new Error('GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64 is not a service account key.');
  }
  const origins = value.GOOGLE_WALLET_ORIGINS.split(',').map((origin) => origin.trim());
  if (origins.some((origin) => !/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/u.test(origin)))
    throw new Error('GOOGLE_WALLET_ORIGINS must list https origins.');
  return {
    issuerId: value.GOOGLE_WALLET_ISSUER_ID,
    serviceAccountEmail: key.client_email,
    privateKeyPem: key.private_key,
    origins,
    defaultLogoUrl: value.GOOGLE_WALLET_LOGO_URL ?? `${origins[0]}/logo-carte.png`,
  };
}
