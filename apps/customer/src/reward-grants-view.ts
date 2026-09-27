import type { components } from '@fideleo/api-client';

export type CustomerRewardGrantList = components['schemas']['CustomerRewardGrantList'];
export type CustomerRewardGrant = components['schemas']['CustomerRewardGrant'];

export function mergeRewardGrantPage(
  current: CustomerRewardGrantList | null,
  page: CustomerRewardGrantList,
  append: boolean,
): CustomerRewardGrantList {
  const items = append && current ? [...current.items, ...page.items] : page.items;
  return {
    items: [...new Map(items.map((item) => [item.grantId, item])).values()],
    nextCursor: page.nextCursor,
  };
}

export function rewardGrantValidityLabel(
  validity: CustomerRewardGrant['validity'],
  revoked = false,
): string {
  if (revoked) return 'Droit révoqué';
  switch (validity) {
    case 'VALID':
      return 'Droit valide';
    case 'EXPIRED':
      return 'Droit expiré';
    case 'NOT_YET_VALID':
      return 'Droit pas encore valide';
  }
}
