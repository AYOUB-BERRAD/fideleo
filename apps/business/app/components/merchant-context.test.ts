import { describe, expect, it, vi } from 'vitest';
import { loadMerchantSelection, selectMerchant } from './merchant-context';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const context = (tenantId: string, tenantName: string, role: string) => ({
  tenantId,
  tenantName,
  staffMembershipId: tenantId,
  role,
  stores: [],
});
const contexts = [context(first, 'Boost', 'MANAGER'), context(second, 'Café Atlas', 'OWNER')];

describe('merchant selection (FID-95)', () => {
  const load = (requested: string, roles?: string[], response?: () => Response) =>
    loadMerchantSelection('session', requested, {
      roles,
      fetchImplementation: vi.fn(async () =>
        response ? response() : Response.json({ contexts }),
      ) as unknown as typeof fetch,
    });

  it('opens the requested merchant, or the first one of the account', async () => {
    expect((await load(second)).tenantId).toBe(second);
    expect((await load('')).tenantId).toBe(first);
    // Un nom tapé à la main ou un commerce d'un autre compte ne bloque plus la page.
    expect((await load('boost')).tenantId).toBe(first);
    expect((await load('33333333-3333-4333-8333-333333333333')).tenantId).toBe(first);
  });

  it('keeps only the merchants where the role allows the page', async () => {
    const selection = await load(first, ['OWNER']);
    expect(selection.merchants?.map((merchant) => merchant.tenantName)).toEqual(['Café Atlas']);
    expect(selection.tenantId).toBe(second);
  });

  it('distinguishes an unreadable list from an empty one', async () => {
    const failed = await load(first, undefined, () => new Response(null, { status: 503 }));
    expect(failed).toEqual({ merchants: null, tenantId: first });
    expect(selectMerchant(null, 'boost').tenantId).toBe('');
    expect(selectMerchant([], first)).toEqual({ merchants: [], tenantId: '' });
  });
});
