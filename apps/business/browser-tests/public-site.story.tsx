import type { PublicOffersResponse } from '@fideleo/contracts';
import { PublicHome } from '../app/fideleoo/public-home';
import { TradePage } from '../app/fideleoo/trade-page';
import { findTrade } from '../app/fideleoo/trades';

const offers: PublicOffersResponse = {
  offers: [
    {
      code: 'decouverte',
      name: 'Découverte',
      monthlyPriceMad: 0,
      maxCustomers: 30,
      maxStores: 1,
      features: ['Toutes les fonctions', 'Sans carte bancaire'],
    },
    {
      code: 'commerce',
      name: 'Commerce',
      monthlyPriceMad: 397,
      maxCustomers: null,
      maxStores: 1,
      features: ['Clients illimités', 'Toutes les fonctions', 'Prix par point de vente'],
    },
  ],
  trialDays: null,
  semiannualDiscountPercent: 17,
  annualDiscountPercent: 17,
};

export function PublicSiteStory({ withOffers = true }: { withOffers?: boolean }) {
  return <PublicHome offers={withOffers ? offers : null} />;
}

export function TradePageStory({ slug }: { slug: string }) {
  return <TradePage trade={findTrade(slug)!} whatsappUrl="https://wa.me/212600000000" />;
}
