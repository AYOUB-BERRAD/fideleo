import { businessOperationContextListResponseSchema } from '@fideleo/contracts';

/**
 * Commerce affiché par une page de l'espace Business (FID-95) : choisi parmi ceux du compte
 * connecté, sans identifiant technique à saisir.
 */
export interface MerchantOption {
  tenantId: string;
  tenantName: string;
  role: string;
}

export interface MerchantSelection {
  /** null : la liste n'a pas pu être lue. */
  merchants: MerchantOption[] | null;
  tenantId: string;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Le commerce demandé s'il est accessible, sinon le premier du compte. */
export function selectMerchant(
  merchants: MerchantOption[] | null,
  requested: string,
): MerchantSelection {
  const wanted = requested.trim().toLowerCase();
  // Liste illisible : on garde un identifiant valide, l'API vérifie les droits de toute façon.
  if (!merchants) return { merchants, tenantId: uuid.test(wanted) ? wanted : '' };
  const match = merchants.find((merchant) => merchant.tenantId.toLowerCase() === wanted);
  return { merchants, tenantId: (match ?? merchants[0])?.tenantId ?? '' };
}

export async function loadMerchantSelection(
  accessToken: string,
  requested: string,
  options: { roles?: readonly string[]; fetchImplementation?: typeof fetch } = {},
): Promise<MerchantSelection> {
  const { roles, fetchImplementation = fetch } = options;
  const apiUrl = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';
  try {
    const response = await fetchImplementation(`${apiUrl}/business/operation-contexts`, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return selectMerchant(null, requested);
    const { contexts } = businessOperationContextListResponseSchema.parse(await response.json());
    const merchants = new Map<string, MerchantOption>();
    for (const { tenantId, tenantName, role } of contexts)
      if (!merchants.has(tenantId) && (!roles || roles.includes(role)))
        merchants.set(tenantId, { tenantId, tenantName, role });
    return selectMerchant([...merchants.values()], requested);
  } catch {
    return selectMerchant(null, requested);
  }
}
