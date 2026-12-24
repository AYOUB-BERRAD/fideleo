import type { BusinessActivity } from '@fideleo/contracts';

/** Réponses de l'écran 2, gardées le temps de l'onglet pour préremplir l'écran 4 (FID-98). */
export interface RememberedBusiness {
  activity: BusinessActivity;
  city: string;
  address: string;
}

const storageKey = 'fideleo-inscription-commerce';

export function rememberBusiness(business: RememberedBusiness): void {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(business));
  } catch {
    // Stockage refusé : l'écran 4 redemande simplement ces champs.
  }
}

export function recallBusiness(): Partial<RememberedBusiness> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '{}');
    return value && typeof value === 'object' ? (value as Partial<RememberedBusiness>) : {};
  } catch {
    return {};
  }
}
