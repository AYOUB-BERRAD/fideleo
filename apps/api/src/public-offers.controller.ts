import type { PublicOffersResponse } from '@fideleo/contracts';
import { Controller, Get, Header, Inject } from '@nestjs/common';
import { PublicRoute } from './authentication';
import { PlatformDependencies } from './platform.controller';

/**
 * Offres publiées, pour la page Tarifs du site public (FID-108, ADR-017 §7). Ni brouillon, ni offre
 * archivée, ni identifiant interne, ni donnée d'un commerce.
 */
@Controller('public/offers')
@PublicRoute()
export class PublicOffersController {
  constructor(@Inject(PlatformDependencies) private readonly dependencies: PlatformDependencies) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(): Promise<PublicOffersResponse> {
    const { plans, settings } = await this.dependencies.console.catalog();
    return {
      offers: plans.flatMap((plan) =>
        plan.status === 'PUBLISHED' && plan.monthlyPriceMad !== null
          ? [
              {
                code: plan.code,
                name: plan.name,
                monthlyPriceMad: plan.monthlyPriceMad,
                maxCustomers: plan.maxCustomers,
                maxStores: plan.maxStores,
                features: [...plan.features],
              },
            ]
          : [],
      ),
      trialDays: settings.trialDays,
      semiannualDiscountPercent: settings.semiannualDiscountPercent,
      annualDiscountPercent: settings.annualDiscountPercent,
    };
  }
}
