/**
 * Caisse activée par lien ou code (FID-80, ADR-015). L'identifiant `fdt_…` reste dans un cookie
 * httpOnly : le navigateur ne le lit jamais, seul le serveur Next le transmet à l'API.
 */
export const TERMINAL_COOKIE = 'fideleo_terminal';

/** Durée de conservation sur l'appareil : la révocation par le propriétaire reste immédiate. */
export const TERMINAL_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

const credentialPattern = /^fdt_[A-Za-z0-9_-]{43}$/u;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;

export function isTerminalCredential(value: string | undefined | null): value is string {
  return typeof value === 'string' && credentialPattern.test(value);
}

/**
 * Lax et non Strict (FID-97) : /caisse ouvert depuis WhatsApp doit retrouver la caisse activée.
 * Les requêtes POST venant d'un autre site n'envoient toujours pas ce cookie.
 */
export function terminalCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: TERMINAL_COOKIE_MAX_AGE_SECONDS,
  };
}

export type TerminalActivationInput = { activationToken: string } | { activationCode: string };

/** Lit la demande d'activation du navigateur : exactement un lien ou un code, bien formé. */
export function parseActivationInput(value: unknown): TerminalActivationInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length !== 1) return null;
  if (typeof body.activationToken === 'string' && tokenPattern.test(body.activationToken))
    return { activationToken: body.activationToken };
  if (typeof body.activationCode === 'string') {
    const code = body.activationCode.trim();
    if (code.length >= 8 && code.length <= 32 && /^[A-Za-z0-9 -]+$/u.test(code))
      return { activationCode: code };
  }
  return null;
}

/** Jeton du lien d'activation, lu dans le fragment `#t=…` (jamais envoyé au serveur par l'URL). */
export function activationTokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/u, '')).get('t');
  return token && tokenPattern.test(token) ? token : null;
}

export interface ActivatedTerminal {
  credential: string;
  label: string;
  tenantName: string;
  storeName: string;
}

/** Appel serveur à l'API : null si le lien ou le code est refusé. */
export async function activateTerminal(
  apiUrl: string,
  input: TerminalActivationInput,
  fetchImplementation: typeof fetch = fetch,
): Promise<ActivatedTerminal | null> {
  const response = await fetchImplementation(`${apiUrl}/terminal-activations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 409 || response.status === 422) return null;
  if (!response.ok) throw new Error(`Terminal activation unavailable (HTTP ${response.status}).`);
  const body = (await response.json()) as Record<string, unknown>;
  const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');
  const credential = text('credential');
  if (!isTerminalCredential(credential)) throw new Error('Invalid terminal activation response.');
  return {
    credential,
    label: text('label'),
    tenantName: text('tenantName'),
    storeName: text('storeName'),
  };
}
