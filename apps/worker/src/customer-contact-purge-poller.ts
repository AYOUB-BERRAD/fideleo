import type { CustomerContactPurger } from '@fideleo/domain';

const scanIntervalMs = 15 * 60_000;
const batchSize = 1_000;

/**
 * Suppression des contacts importés arrivés au bout de leurs 90 jours (FID-107, ADR-025). Cherche
 * au plus toutes les 15 minutes, et continue sans attendre tant qu'un lot complet est supprimé.
 */
export class CustomerContactPurgePoller {
  private nextScanAt = 0;

  constructor(
    private readonly purger: CustomerContactPurger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async processOnce(): Promise<number> {
    const now = this.now();
    if (now.getTime() < this.nextScanAt) return 0;
    const purged = await this.purger.purgeExpired({ now, limit: batchSize });
    if (purged < batchSize) this.nextScanAt = now.getTime() + scanIntervalMs;
    return purged;
  }
}
