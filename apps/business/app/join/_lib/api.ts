/** Appels serveur à l'API Fideleo pour l'adhésion web (FID-79). Jamais depuis le navigateur. */
import type { JoinPreferences } from './oauth';

/** Version du texte de consentement WALLET affiché sur l'écran d'adhésion (FID-88). */
export const walletConsentPolicyVersion = 'wallet-marketing-v1';

export interface JoinStore {
  id: string;
  tenantId: string;
  tenantName: string;
  name: string;
  city: string | null;
  benefits: string | null;
}

export type JoinOutcome =
  | { status: 'READY'; code: string; googleWalletSaveUrl: string | null }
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
  const membership = (await joined.json()) as { id?: unknown; status?: unknown };
  if (typeof membership.id !== 'string' || !isStoreId(membership.id))
    throw new Error('Membership join returned no id.');
  if (membership.status !== 'ACTIVE') return { status: 'UNAVAILABLE' };

  const issued = await fetchImplementation(
    `${apiUrl}/me/memberships/${membership.id}/wallet-card`,
    {
      method: 'POST',
      headers,
      body: '{}',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    },
  );
  if (issued.status === 409) return { status: 'UNAVAILABLE' };
  if (issued.status !== 201)
    throw new Error(`Wallet card issuance failed (HTTP ${issued.status}).`);
  const card = (await issued.json()) as { code?: unknown; googleWalletSaveUrl?: unknown };
  if (typeof card.code !== 'string' || !/^FDC1-[A-Z2-7]{26}$/u.test(card.code))
    throw new Error('Wallet card issuance returned no code.');
  if (preferences?.walletConsent)
    await savePreferences(apiUrl, membership.id, headers, preferences, fetchImplementation);
  const url = card.googleWalletSaveUrl;
  return {
    status: 'READY',
    code: card.code,
    googleWalletSaveUrl:
      typeof url === 'string' && url.startsWith('https://pay.google.com/gp/v/save/') ? url : null,
  };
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
    const consent = await fetchImplementation(
      `${apiUrl}/me/memberships/${membershipId}/consents/WALLET`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({ decision: 'GRANTED', policyVersion: walletConsentPolicyVersion }),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!consent.ok || !preferences.birthday) return;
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
