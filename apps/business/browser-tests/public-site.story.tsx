import type { PublicOffersResponse } from '@fideleo/contracts';
import { PublicHome } from '../app/fideleo/public-home';
import { TradePage } from '../app/fideleo/trade-page';
import { findTrade } from '../app/fideleo/trades';

const offers: PublicOffersResponse = {
  offers: [
    {
      code: 'decouverte',
      name: 'Découverte',
      monthlyPriceMad: 0,
      maxCustomers: null,
      maxStores: 1,
      features: ['1 carte de fidélité', 'Caisse sur téléphone'],
    },
    {
      code: 'essai',
      name: 'Offre de test',
      monthlyPriceMad: 100,
      maxCustomers: 1500,
      maxStores: 2,
      features: ['Tableau de bord complet'],
    },
  ],
  trialDays: 14,
  semiannualDiscountPercent: null,
  annualDiscountPercent: 10,
};

export function PublicSiteStory({ withOffers = true }: { withOffers?: boolean }) {
  return <PublicHome offers={withOffers ? offers : null} />;
}

export function TradePageStory({ slug }: { slug: string }) {
  return <TradePage trade={findTrade(slug)!} whatsappUrl="https://wa.me/212600000000" />;
}
