/**
 * Heure du serveur vue de la caisse (FID-103). Une tablette mal réglée faisait refuser les passages
 * (heure dans le futur) ou expirer aussitôt la lecture d'une carte. Chaque réponse du serveur porte
 * son heure (`Date`) ; l'écart mesuré corrige l'heure de l'appareil.
 */
const toleranceMs = 5_000;

export interface ServerClock {
  now(): number;
  observe(dateHeader: string | null): void;
}

export function createServerClock(deviceNow: () => number = Date.now): ServerClock {
  let offsetMs = 0;
  return {
    now: () => deviceNow() + offsetMs,
    observe(dateHeader) {
      const serverTime = Date.parse(dateHeader ?? '');
      if (Number.isNaN(serverTime)) return;
      // L'en-tête est arrondi à la seconde : un petit écart n'est pas une erreur de réglage.
      const difference = serverTime - deviceNow();
      offsetMs = Math.abs(difference) > toleranceMs ? difference : 0;
    },
  };
}
