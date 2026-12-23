import { fetchJoinStore } from '../../join/_lib/api';

/**
 * Affiches QR du comptoir (FID-92, lot B3). Lecture seule : contextes du personnel connecté et
 * annuaire public existants, aucun nouvel endpoint.
 */
export interface PosterStore {
  tenantId: string;
  tenantName: string;
  storeId: string;
  storeName: string;
  /** Publié dans l'annuaire : sinon le QR mène à une page introuvable. */
  published: boolean;
  city: string | null;
  benefits: string | null;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, max) : null;
}

/** Magasins visibles par le membre du personnel, dans l'ordre des contextes. */
export function readPosterContexts(
  body: unknown,
): Omit<PosterStore, 'published' | 'city' | 'benefits'>[] {
  const contexts =
    body && typeof body === 'object' && Array.isArray((body as { contexts?: unknown }).contexts)
      ? ((body as { contexts: unknown[] }).contexts as Record<string, unknown>[])
      : [];
  const stores: Omit<PosterStore, 'published' | 'city' | 'benefits'>[] = [];
  const seen = new Set<string>();
  for (const context of contexts) {
    const tenantId = context?.tenantId;
    const tenantName = text(context?.tenantName, 120);
    if (typeof tenantId !== 'string' || !uuid.test(tenantId) || !tenantName) continue;
    for (const store of Array.isArray(context.stores) ? context.stores : []) {
      const value = store as Record<string, unknown>;
      const storeId = value?.storeId;
      const storeName = text(value?.storeName, 120);
      if (typeof storeId !== 'string' || !uuid.test(storeId) || !storeName || seen.has(storeId))
        continue;
      seen.add(storeId);
      stores.push({ tenantId, tenantName, storeId, storeName });
    }
  }
  return stores;
}

/** Ajoute l'état de publication et l'avantage affiché par l'annuaire public. */
export async function loadPosterStores(
  apiUrl: string,
  accessToken: string,
  fetchImplementation: typeof fetch = fetch,
): Promise<PosterStore[]> {
  const response = await fetchImplementation(`${apiUrl}/business/operation-contexts`, {
    headers: { authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Operation contexts unavailable (HTTP ${response.status}).`);
  const stores = readPosterContexts(await response.json());
  return Promise.all(
    stores.map(async (store) => {
      const published = await fetchJoinStore(apiUrl, store.storeId, fetchImplementation).catch(
        () => null,
      );
      return {
        ...store,
        published: published !== null,
        city: published?.city ?? null,
        benefits: published?.benefits ?? null,
      };
    }),
  );
}

/** Réglages de publication, ouverts directement sur ce commerce et ce magasin (FID-95). */
export function publishHref({ tenantId, storeId }: Pick<PosterStore, 'tenantId' | 'storeId'>) {
  return `/directory-settings?${new URLSearchParams({ tenantId, storeId })}`;
}

/** Textes de l'affiche, en français puis en arabe (à relire par ayoub). */
export const posterTexts = Object.freeze({
  title: { fr: ['Scanne,', 'c’est ta carte', 'fidélité'], ar: 'امسح الرمز لتحصل على بطاقة الوفاء' },
  subtitle: { fr: 'Sur ton téléphone, sans appli', ar: 'على هاتفك، بدون تطبيق' },
});

/** Origine publique des liens d'adhésion : JOIN_PUBLIC_ORIGIN (FID-79), sinon l'hôte appelé. */
export function posterOrigin(
  configured: string | undefined,
  headers: { get(name: string): string | null },
): string {
  const origin = (configured ?? '').replace(/\/+$/u, '');
  if (origin) return origin;
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? 'localhost:3000';
  const protocol =
    headers.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${protocol}://${host}`;
}
