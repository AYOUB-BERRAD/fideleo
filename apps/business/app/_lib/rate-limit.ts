/** Adresse du client, écrite en dernier par le proxy de tête ; les valeurs d'avant sont libres. */
export function clientAddress(headers: Headers): string {
  return headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'inconnue';
}

const windowMs = 60_000;
/** Au-delà, les adresses les plus anciennes sont oubliées : la mémoire reste bornée. */
const maximumAddresses = 10_000;

/**
 * Compteur par minute, en mémoire du processus (FID-99). Suffisant pour le pilote à une instance ;
 * avec plusieurs instances, la limite s'applique à chacune.
 */
export class RateLimiter {
  private window = 0;
  private readonly counts = new Map<string, number>();

  constructor(private readonly limit: number) {}

  accept(address: string, now: number): boolean {
    const window = Math.floor(now / windowMs);
    if (window !== this.window) {
      this.window = window;
      this.counts.clear();
    }
    const count = (this.counts.get(address) ?? 0) + 1;
    if (count === 1 && this.counts.size >= maximumAddresses) {
      const oldest = this.counts.keys().next().value;
      if (oldest !== undefined) this.counts.delete(oldest);
    }
    this.counts.set(address, count);
    return count <= this.limit;
  }
}
