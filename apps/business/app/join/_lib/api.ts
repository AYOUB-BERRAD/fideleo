/** Appels serveur à l'API Fideleoo pour l'adhésion web (FID-79). Jamais depuis le navigateur. */
import { walletConsentVersion } from './i18n';
import type { JoinPreferences } from './oauth';

export interface JoinStore {
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  city: string | null;
  benefits: string | null;
}

export type JoinOutcome =
  | {
      status: 'READY';
      code: string;
      googleWalletSaveUrl: string | null;
      appleWalletSaveUrl: string | null;
    }
  | { status: 'UNAVAILABLE' };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isStoreId(value: string): boolean {
  return uuidPattern.test(value);
}

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, max) : null;
}

/** Magasin publié dans l'annuaire public, ou null s'il n'existe pas ou n'est pas publié. */
export async function fetchJoinStore(
  apiUrl: string,
  storeId: string,
  fetchImplementation: typeof fetch = fetch,
): Promise<JoinStore | null> {
  if (!isStoreId(storeId)) return null;
  const response = await fetchImplementation(`${apiUrl}/public/directory/stores/${storeId}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  }).catch((cause: unknown) => {
    // API arrêtée ou trop lente (FID-96) : la page affiche « indisponible » au lieu de planter.
    throw new Error('Directory unavailable (no response).', { cause });
  });
  if (response.status === 404 || response.status === 422) return null;
  if (!response.ok) throw new Error(`Directory unavailable (HTTP ${response.status}).`);
  const body = (await response.json()) as Record<string, unknown>;
  const tenantId = typeof body.tenantId === 'string' ? body.tenantId : '';
  const tenantName = text(body.tenantName, 120);
  const name = text(body.name, 120);
  if (!isStoreId(tenantId) || !tenantName || !name) return null;
  return {
    id: storeId,
    tenantId,
    tenantName,
    name,
    city: text(body.city, 120),
    benefits: text(body.benefits, 200),
  };
}

/**
 * Rejoint le commerce (idempotent) puis émet la carte Wallet du Customer connecté. Le jeton
 * d'accès WorkOS n'est utilisé qu'ici, côté serveur, et n'est jamais conservé.
 */
export async function joinAndIssueCard(
  apiUrl: string,
  tenantId: string,
  accessToken: string,
  fetchImplementation: typeof fetch = fetch,
  preferences?: JoinPreferences,
): Promise<JoinOutcome> {
  const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
  const joined = await fetchImplementation(`${apiUrl}/tenants/${tenantId}/memberships`, {
    method: 'POST',
    headers,
    body: '{}',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (joined.status === 409) return { status: 'UNAVAILABLE' };
  if (!joined.ok) throw new Error(`Membership join failed (HTTP ${joined.status}).`);
  const membership = (await joined.json()) as {
    membershipId?: unknown;
    status?: unknown;
  };
  // Nom du contrat OpenAPI (CustomerMembership) : `membershipId`, jamais `id` (FID-98).
  const { membershipId } = membership;
  if (typeof membershipId !== 'string' || !isStoreId(membershipId))
    throw new Error('Membership join returned no id.');
  if (membership.status !== 'ACTIVE') return { status: 'UNAVAILABLE' };

  const issued = await fetchImplementation(`${apiUrl}/me/memberships/${membershipId}/wallet-card`, {
    method: 'POST',
    headers,
    body: '{}',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (issued.status === 409) return { status: 'UNAVAILABLE' };
  if (issued.status !== 201)
    throw new Error(`Wallet card issuance failed (HTTP ${issued.status}).`);
  const card = (await issued.json()) as {
    code?: unknown;
    googleWalletSaveUrl?: unknown;
    appleWalletSaveUrl?: unknown;
  };
  if (typeof card.code !== 'string' || !/^FDC1-[A-Z2-7]{26}$/u.test(card.code))
    throw new Error('Wallet card issuance returned no code.');
  if (preferences?.withdrawConsent)
    await putConsent(apiUrl, membershipId, headers, 'DENIED', preferences, fetchImplementation);
  if (preferences?.walletConsent)
    await savePreferences(apiUrl, membershipId, headers, preferences, fetchImplementation);
  const url = card.googleWalletSaveUrl;
  return {
    status: 'READY',
    code: card.code,
    googleWalletSaveUrl:
      typeof url === 'string' && url.startsWith('https://pay.google.com/gp/v/save/') ? url : null,
    appleWalletSaveUrl: appleSaveUrl(card.appleWalletSaveUrl),
  };
}

/** Lien Apple Wallet (FID-91) : https chez Passinstance seulement. */
function appleSaveUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' &&
      (host === 'passinstance.com' || host.endsWith('.passinstance.com'))
      ? value
      : null;
  } catch {
    return null;
  }
}

/**
 * Enregistre la décision WALLET du client. Un retrait qui échoue doit se voir : l'erreur remonte et
 * la page demande de réessayer, au lieu de laisser croire que les messages s'arrêtent (FID-99).
 */
async function putConsent(
  apiUrl: string,
  membershipId: string,
  headers: Record<string, string>,
  decision: 'GRANTED' | 'DENIED',
  preferences: JoinPreferences,
  fetchImplementation: typeof fetch,
): Promise<void> {
  const response = await fetchImplementation(
    `${apiUrl}/me/memberships/${membershipId}/wallet-consent`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({ decision, policyVersion: walletConsentVersion(preferences.language) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) throw new Error(`Wallet consent failed (HTTP ${response.status}).`);
}

/**
 * Enregistre le consentement WALLET puis l'anniversaire (FID-88 étape 2). Au mieux : la carte
 * est déjà émise, un échec ici ne bloque pas l'adhésion.
 */
async function savePreferences(
  apiUrl: string,
  membershipId: string,
  headers: Record<string, string>,
  preferences: JoinPreferences,
  fetchImplementation: typeof fetch,
): Promise<void> {
  try {
    await putConsent(apiUrl, membershipId, headers, 'GRANTED', preferences, fetchImplementation);
    if (!preferences.birthday) return;
    await fetchImplementation(`${apiUrl}/me/memberships/${membershipId}/birthday`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(preferences.birthday),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    // Au mieux : le client pourra redonner son accord plus tard.
  }
}
