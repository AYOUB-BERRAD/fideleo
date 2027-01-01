import { publicOffersSchema, type PublicOffersResponse } from '@fideleo/contracts';

/** Offres publiées dans la console superadmin (FID-108). Une panne masque la section, sans erreur. */
export async function readPublicOffers(
  request: typeof fetch = fetch,
): Promise<PublicOffersResponse | null> {
  try {
    const response = await request(
      `${process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1'}/public/offers`,
      { cache: 'no-store', signal: AbortSignal.timeout(2000) },
    );
    if (!response.ok) return null;
    return publicOffersSchema.parse(await response.json());
  } catch {
    return null;
  }
}

/** Prix mensuel équivalent après remise, arrondi comme dans la console (dirhams entiers). */
export function periodTotalMad(monthlyPriceMad: number, months: number, discount: number): number {
  return Math.round((monthlyPriceMad * months * (100 - discount)) / 100);
}
