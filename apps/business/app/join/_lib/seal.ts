import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Cookies d'adhésion chiffrés et authentifiés (AES-256-GCM) avec une date d'expiration interne :
 * le navigateur ne peut ni les lire ni les modifier, et un cookie ancien est refusé.
 */
const version = 'v1';

/**
 * Un navigateur ignore sans prévenir un cookie de plus de 4 096 octets, nom et attributs compris.
 * Le lien Google Wallet signé dépasse cette taille une fois chiffré : la valeur est découpée en
 * plusieurs cookies `<nom>`, `<nom>.1`… (FID-98), sous la limite d'en-têtes de Node (16 Kio).
 */
const cookieChunkLength = 3500;
const maxCookieChunks = 3;
const maxSealedLength = cookieChunkLength * maxCookieChunks;

/** Morceaux à poser, ou null si la valeur est trop grande même découpée. */
export function splitSealed(
  name: string,
  sealed: string,
): Array<{ name: string; value: string }> | null {
  if (sealed.length > maxSealedLength) return null;
  return Array.from({ length: maxCookieChunks }, (_, index) => ({
    name: index === 0 ? name : `${name}.${index}`,
    // Un morceau vide efface celui d'une carte précédente plus longue.
    value: sealed.slice(index * cookieChunkLength, (index + 1) * cookieChunkLength),
  }));
}

/** Recolle les morceaux ; un morceau manquant rend la valeur illisible (AES-GCM), donc refusée. */
export function joinSealed(
  name: string,
  read: (name: string) => string | undefined,
): string | undefined {
  const parts = Array.from({ length: maxCookieChunks }, (_, index) =>
    read(index === 0 ? name : `${name}.${index}`),
  );
  return parts[0] ? parts.map((part) => part ?? '').join('') : undefined;
}

function key(secret: string): Buffer {
  return createHash('sha256').update(`fideleo-join:${secret}`).digest();
}

export function seal(value: unknown, secret: string, now: Date, ttlMs: number): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv);
  const plain = JSON.stringify({ exp: now.getTime() + ttlMs, value });
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [version, iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

export function unseal<T>(sealed: string | undefined, secret: string, now: Date): T | null {
  if (!sealed || sealed.length > maxSealedLength) return null;
  const [prefix, iv, tag, body] = sealed.split('.');
  if (prefix !== version || !iv || !tag || !body) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(secret), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plain) as { exp?: unknown; value?: unknown };
    if (typeof parsed.exp !== 'number' || parsed.exp <= now.getTime()) return null;
    return parsed.value as T;
  } catch {
    return null;
  }
}
