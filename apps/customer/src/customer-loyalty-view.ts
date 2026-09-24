import type { CustomerLoyalty } from './api';

export type CustomerLoyaltyHistoryEntry = CustomerLoyalty['history']['items'][number];

export function mergeLoyaltyHistory(
  current: CustomerLoyalty | null,
  page: CustomerLoyalty,
  append: boolean,
): CustomerLoyalty {
  if (!append || !current || current.membershipId !== page.membershipId) return page;
  return {
    ...page,
    history: {
      items: [
        ...current.history.items,
        ...page.history.items.filter(
          (item) =>
            !current.history.items.some((known) => known.ledgerEntryId === item.ledgerEntryId),
        ),
      ],
      nextCursor: page.history.nextCursor,
    },
  };
}

export function loyaltyUnitLabel(unit: CustomerLoyalty['unit']): string {
  return unit === 'POINTS' ? 'points' : 'visites';
}

export function historySourceLabel(entry: CustomerLoyaltyHistoryEntry): string {
  switch (entry.source.kind) {
    case 'ACTIVITY':
      return `${entry.source.activityKind === 'PURCHASE' ? 'Achat' : 'Visite'} chez ${entry.source.storeName}`;
    case 'ADJUSTMENT':
      return `${entry.source.adjustmentKind === 'RETURN' ? 'Retour' : 'Correction'} de l’activité du ${new Date(entry.source.activityOccurredAt).toLocaleDateString()} chez ${entry.source.storeName}`;
    case 'REWARD_FULFILLMENT':
      return `Avantage ${entry.source.rewardName} remis chez ${entry.source.storeName}`;
    case 'EXPIRATION':
      return 'Expiration d’unités';
    case 'OTHER':
      return entry.entryKind === 'CREDIT' ? 'Crédit fidélité' : 'Débit fidélité';
  }
}
