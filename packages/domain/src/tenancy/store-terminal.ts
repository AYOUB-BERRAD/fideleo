/**
 * FID-80 (ADR-015, proposé) : caisse de magasin activée par lien ou par code.
 *
 * Une caisse agit avec une identité technique `fideleo-terminal` et une StaffMembership CASHIER
 * limitée à son magasin. Le domaine porte les formats et les règles ; le hachage et l'aléa
 * appartiennent à la couche application.
 */

/** Fournisseur d'identité réservé aux caisses : jamais WorkOS, jamais créé par une autre voie. */
export const STORE_TERMINAL_PROVIDER = 'fideleo-terminal';

/** Durée de validité d'un lien ou d'un code d'activation. */
export const STORE_TERMINAL_ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;

export const STORE_TERMINAL_LABEL_MAX_LENGTH = 60;

export const storeTerminalStatuses = ['PENDING', 'ACTIVE', 'REVOKED'] as const;
export type StoreTerminalStatus = (typeof storeTerminalStatuses)[number];

export type StoreTerminalErrorCode =
  | 'STORE_TERMINAL_INVALID'
  | 'STORE_TERMINAL_NOT_FOUND'
  | 'STORE_TERMINAL_STORE_INACTIVE'
  | 'STORE_TERMINAL_SCOPE_INVALID'
  | 'STORE_TERMINAL_ACTIVATION_INVALID';

export class StoreTerminalError extends Error {
  constructor(
    readonly code: StoreTerminalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'StoreTerminalError';
  }
}

export interface StoreTerminal {
  id: string;
  tenantId: string;
  storeId: string;
  staffMembershipId: string;
  label: string;
  status: StoreTerminalStatus;
  /** Échéance du lien et du code tant que la caisse attend son activation. */
  activationExpiresAt: Date | null;
  createdAt: Date;
  activatedAt: Date | null;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
}

/** État affiché au propriétaire : une caisse en attente dont l'échéance est passée a expiré. */
export function storeTerminalDisplayStatus(
  terminal: Pick<StoreTerminal, 'status' | 'activationExpiresAt'>,
  now: Date,
): StoreTerminalStatus | 'EXPIRED' {
  if (
    terminal.status === 'PENDING' &&
    terminal.activationExpiresAt !== null &&
    terminal.activationExpiresAt.getTime() <= now.getTime()
  )
    return 'EXPIRED';
  return terminal.status;
}

/** Libellé libre (« Comptoir », « Youssef ») : espaces bordants retirés, 1 à 60 caractères. */
export function normalizeStoreTerminalLabel(value: string): string {
  const label = value.trim().replace(/\s+/gu, ' ');
  if (
    label.length < 1 ||
    label.length > STORE_TERMINAL_LABEL_MAX_LENGTH ||
    /[\p{Cc}\p{Cf}]/u.test(label)
  )
    throw new StoreTerminalError(
      'STORE_TERMINAL_INVALID',
      `A terminal label has 1 to ${STORE_TERMINAL_LABEL_MAX_LENGTH} visible characters.`,
    );
  return label;
}

/** Base32 de Crockford : pas de I, L, O ni U, lisible à voix haute et au clavier. */
const activationCodeAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ACTIVATION_CODE_LENGTH = 8;

/** Code d'activation de 8 caractères (40 bits) à partir de 5 octets aléatoires. */
export function encodeStoreTerminalActivationCode(randomBytes: Uint8Array): string {
  if (randomBytes.length !== 5)
    throw new StoreTerminalError(
      'STORE_TERMINAL_INVALID',
      'An activation code needs exactly 5 random bytes.',
    );
  let value = 0n;
  for (const byte of randomBytes) value = (value << 8n) | BigInt(byte);
  let output = '';
  for (let index = ACTIVATION_CODE_LENGTH - 1; index >= 0; index -= 1)
    output += activationCodeAlphabet[Number((value >> BigInt(index * 5)) & 31n)];
  return output;
}

/** Affichage `XXXX-XXXX`. */
export function formatStoreTerminalActivationCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Lecture tolérante d'un code tapé : casse, espaces et tirets ignorés, O lu comme 0, I et L lus
 * comme 1. Renvoie null si le code n'a pas la bonne forme.
 */
export function normalizeStoreTerminalActivationCode(value: string): string | null {
  if (value.length > 32) return null;
  const code = value
    .toUpperCase()
    .replace(/[\s-]/gu, '')
    .replace(/O/gu, '0')
    .replace(/[IL]/gu, '1');
  if (code.length !== ACTIVATION_CODE_LENGTH) return null;
  for (const character of code) if (!activationCodeAlphabet.includes(character)) return null;
  return code;
}

/** Jeton du lien d'activation : 32 octets en base64url sans remplissage. */
export function isStoreTerminalActivationToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/u.test(value);
}

const CREDENTIAL_PREFIX = 'fdt_';

/** Identifiant secret d'une caisse activée : `fdt_` + 32 octets en base64url. */
export function isStoreTerminalCredential(value: string): boolean {
  return (
    value.startsWith(CREDENTIAL_PREFIX) &&
    isStoreTerminalActivationToken(value.slice(CREDENTIAL_PREFIX.length))
  );
}

export function storeTerminalCredential(randomPart: string): string {
  if (!isStoreTerminalActivationToken(randomPart))
    throw new StoreTerminalError('STORE_TERMINAL_INVALID', 'The terminal credential is invalid.');
  return `${CREDENTIAL_PREFIX}${randomPart}`;
}

export interface CreateStoreTerminalRecord {
  terminalId: string;
  staffUserId: string;
  staffMembershipId: string;
  storeScopeId: string;
  tenantId: string;
  storeId: string;
  label: string;
  creatorMembershipId: string;
  activationTokenHash: string;
  activationCodeHash: string;
  activationExpiresAt: Date;
  auditId: string;
  requestId: string;
  now: Date;
}

export interface ActivatedStoreTerminal {
  terminalId: string;
  tenantId: string;
  storeId: string;
  label: string;
  tenantName: string;
  storeName: string;
  activatedAt: Date;
}

export interface AuthenticatedStoreTerminal {
  terminalId: string;
  tenantId: string;
  storeId: string;
  label: string;
  activatedAt: Date;
}

export interface StoreTerminalRepository {
  create(input: CreateStoreTerminalRecord): Promise<StoreTerminal>;
  list(input: { tenantId: string; storeId?: string }): Promise<readonly StoreTerminal[]>;
  revoke(input: {
    tenantId: string;
    terminalId: string;
    actorMembershipId: string;
    auditId: string;
    requestId: string;
    now: Date;
  }): Promise<boolean>;
  activate(input: {
    activationTokenHash: string | null;
    activationCodeHash: string | null;
    credentialHash: string;
    auditId: string;
    now: Date;
  }): Promise<ActivatedStoreTerminal | null>;
  authenticate(input: {
    credentialHash: string;
    now: Date;
  }): Promise<AuthenticatedStoreTerminal | null>;
}
