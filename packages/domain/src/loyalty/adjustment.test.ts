import { describe, expect, it } from 'vitest';
import {
  createActivityReversal,
  createLoyaltyAdjustmentResult,
  LoyaltyAdjustmentError,
} from './adjustment';

const reversal = {
  id: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  activityId: '00000000-0000-4000-8000-000000000003',
  accountId: '00000000-0000-4000-8000-000000000004',
  ledgerEntryId: '00000000-0000-4000-8000-000000000005',
  kind: 'RETURN' as const,
  sourceRef: 'return:42',
  quantity: 7n,
  reason: 'Customer returned the qualifying purchase.',
  actorRef: 'staff-membership:00000000-0000-4000-8000-000000000006',
  occurredAt: new Date('2026-09-17T10:00:00.000Z'),
  recordedAt: new Date('2026-09-17T10:00:00.000Z'),
};

describe('Activity reversal', () => {
  it('keeps positive business quantity and derives debt from a signed balance', () => {
    const created = createActivityReversal(reversal);
    expect(created.quantity).toBe(7n);
    expect(
      createLoyaltyAdjustmentResult({ reversal: created, unit: 'POINTS', balance: -5n }),
    ).toEqual({
      adjustmentId: reversal.id,
      activityId: reversal.activityId,
      kind: 'RETURN',
      unit: 'POINTS',
      quantity: '7',
      ledgerEntryId: reversal.ledgerEntryId,
      balance: '-5',
      available: '0',
      debt: '5',
    });
  });

  it.each([
    { quantity: 0n },
    { quantity: -1n },
    { quantity: 9_223_372_036_854_775_808n },
    { reason: '' },
    { reason: ' outer whitespace ' },
    { reason: 'control\ncharacter' },
    { reason: 'x'.repeat(501) },
  ])('rejects invalid compensation input %#', (override) => {
    expect(() => createActivityReversal({ ...reversal, ...override })).toThrowError(
      LoyaltyAdjustmentError,
    );
  });
});
