import { describe, expect, it } from 'vitest';
import {
  createRewardStock,
  createRewardVersion,
  rewardStockAvailable,
  updateRewardVersionDraft,
  validateRewardCost,
} from './reward';
import type { RewardError } from './reward';

const now = new Date('2026-09-19T12:00:00.000Z');

function draft(costUnits = 0n) {
  return createRewardVersion({
    id: '00000000-0000-4000-8000-000000000001',
    tenantId: '00000000-0000-4000-8000-000000000002',
    rewardId: '00000000-0000-4000-8000-000000000003',
    version: 1,
    unit: 'POINTS',
    description: 'Café offert',
    costUnits,
    conditions: { kind: 'TERMS', summary: 'Dans les magasins participants.' },
    now,
  });
}

describe('reward catalog domain', () => {
  it('accepts zero and PostgreSQL bigint boundary costs without number conversion', () => {
    expect(draft(0n).costUnits).toBe(0n);
    expect(validateRewardCost(9_223_372_036_854_775_807n)).toBe(9_223_372_036_854_775_807n);
  });

  it.each([-1n, 9_223_372_036_854_775_808n])('rejects invalid cost %s', (costUnits) => {
    expect(() => validateRewardCost(costUnits)).toThrowError(
      expect.objectContaining<Partial<RewardError>>({ code: 'REWARD_COST_INVALID' }),
    );
  });

  it('validates closed condition JSON and preserves published history', () => {
    expect(() =>
      createRewardVersion({
        ...draft(),
        now,
        conditions: { kind: 'TERMS', summary: '' },
      }),
    ).toThrowError(expect.objectContaining({ code: 'REWARD_CONDITIONS_INVALID' }));
    expect(() =>
      updateRewardVersionDraft({ ...draft(), status: 'PUBLISHED', publishedAt: now }, { now }),
    ).toThrowError(expect.objectContaining({ code: 'REWARD_VERSION_NOT_DRAFT' }));
  });

  it('distinguishes bounded zero, unlimited stock and stock below reservations', () => {
    const bounded = createRewardStock({
      id: '00000000-0000-4000-8000-000000000004',
      tenantId: '00000000-0000-4000-8000-000000000002',
      rewardId: '00000000-0000-4000-8000-000000000003',
      storeId: '00000000-0000-4000-8000-000000000005',
      mode: 'BOUNDED',
      remainingQuantity: 4n,
      reservedQuantity: 4n,
      now,
    });
    expect(rewardStockAvailable(bounded)).toBe(0n);
    expect(
      rewardStockAvailable(
        createRewardStock({ ...bounded, mode: 'UNLIMITED', remainingQuantity: null, now }),
      ),
    ).toBeNull();
    expect(() =>
      createRewardStock({ ...bounded, remainingQuantity: 3n, reservedQuantity: 4n, now }),
    ).toThrowError(expect.objectContaining({ code: 'REWARD_STOCK_BELOW_RESERVED' }));
  });
});
