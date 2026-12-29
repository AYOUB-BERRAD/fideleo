/**
 * Heure du serveur, déduite de l'en-tête `Date` de ses réponses (FID-104). L'horloge d'un téléphone
 * peut être fausse de plusieurs minutes : un QR valable paraîtrait expiré, une session morte valable.
 */
let offsetMs = 0;

export function observeServerDate(header: string | null, now: number = Date.now()): void {
  const server = Date.parse(header ?? '');
  if (Number.isNaN(server)) return;
  const difference = server - now;
  // `Date` est à la seconde près : un petit écart n'est que l'arrondi et le trajet.
  offsetMs = Math.abs(difference) > 2_000 ? difference : 0;
}

export function serverNow(): number {
  return Date.now() + offsetMs;
}
