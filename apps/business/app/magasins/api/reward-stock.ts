import type { BusinessRewardListResponse } from '@fideleo/contracts';
import { ownerApiRequest } from '../../caisses/api/owner';

/**
 * Un magasin neuf n'a aucun stock : toute remise y est refusée. Les récompenses illimitées dans
 * tous les autres magasins le deviennent aussi ici ; celles qui sont comptées restent à saisir.
 * Renvoie vrai si le propriétaire doit encore passer par la page Récompenses.
 */
export async function openUnlimitedRewards(tenantId: string, storeId: string): Promise<boolean> {
  const tenant = { 'x-tenant-id': tenantId };
  let remaining = false;
  let cursor: string | null = null;
  do {
    const query: string = new URLSearchParams({
      limit: '50',
      ...(cursor ? { cursor } : {}),
    }).toString();
    const response = await ownerApiRequest(`/business/rewards?${query}`, { headers: tenant });
    if (!response.ok) return true;
    const page = (await response.json()) as BusinessRewardListResponse;
    for (const reward of page.items) {
      if (reward.status !== 'ACTIVE') continue;
      const others = reward.stocks.filter((stock) => stock.storeId !== storeId);
      if (others.length === 0 || others.some((stock) => stock.mode !== 'UNLIMITED')) {
        remaining = true;
        continue;
      }
      const saved = await ownerApiRequest(
        `/business/rewards/${reward.id}/stores/${storeId}/stock`,
        {
          method: 'PUT',
          headers: {
            ...tenant,
            'content-type': 'application/json',
            'if-match': '"stock-0"',
            'idempotency-key': `store-stock-${storeId}-${reward.id}`,
          },
          body: JSON.stringify({ mode: 'UNLIMITED', reason: 'Nouveau magasin' }),
        },
      );
      if (!saved.ok) remaining = true;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return remaining;
}
