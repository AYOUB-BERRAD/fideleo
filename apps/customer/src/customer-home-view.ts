import type { CustomerMerchantList, CustomerQrToken, MembershipList } from './api';

export type CustomerScreen =
  | 'home'
  | 'loyalty'
  | 'engagement'
  | 'history'
  | 'rewards'
  | 'qr'
  | 'discover'
  | 'join'
  | 'profile'
  | 'profile-consents'
  | 'notifications';

export function mergeMembershipPage(
  current: MembershipList | null,
  page: MembershipList,
  append: boolean,
): MembershipList {
  if (!append || !current) return page;
  return {
    items: [
      ...current.items,
      ...page.items.filter(
        (item) => !current.items.some((known) => known.membershipId === item.membershipId),
      ),
    ],
    nextCursor: page.nextCursor,
  };
}

export function mergeMerchantPage(
  current: CustomerMerchantList | null,
  page: CustomerMerchantList,
  append: boolean,
): CustomerMerchantList {
  if (!append || !current) return page;
  return {
    items: [
      ...current.items,
      ...page.items.filter(
        (item) => !current.items.some((known) => known.tenantId === item.tenantId),
      ),
    ],
    nextCursor: page.nextCursor,
  };
}

export function qrTokenIsUsable(token: CustomerQrToken | null, now: number): boolean {
  return token !== null && Date.parse(token.expiresAt) > now;
}
