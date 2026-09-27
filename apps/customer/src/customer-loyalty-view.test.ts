import { describe, expect, it } from 'vitest';
import { historySourceLabel, loyaltyUnitLabel, mergeLoyaltyHistory } from './customer-loyalty-view';
import type { CustomerLoyalty } from './api';

const base: CustomerLoyalty = {
  membershipId: '00000000-0000-4000-8000-000000000001',
  membershipStatus: 'ACTIVE',
  programName: 'Programme Alpha',
  programStatus: 'ACTIVE',
  unit: 'POINTS',
  balance: '9007199254740993',
  available: '9007199254740990',
  debt: '0',
  activeHolds: '3',
  asOf: '2026-09-24T10:00:00.000Z',
  tier: {
    membershipId: '00000000-0000-4000-8000-000000000001',
    programId: '00000000-0000-4000-8000-000000000010',
    programVersionId: '00000000-0000-4000-8000-000000000011',
    qualifyingUnits: '100',
    windowDays: 365,
    current: null,
    next: null,
    unitsToNext: null,
    history: [],
  },
  history: {
    items: [
      {
        ledgerEntryId: '10000000-0000-4000-8000-000000000001',
        entryKind: 'CREDIT',
        quantity: '9007199254740993',
        occurredAt: '2026-09-24T09:00:00.000Z',
        recordedAt: '2026-09-24T09:00:01.000Z',
        source: {
          kind: 'ACTIVITY',
          activityId: '20000000-0000-4000-8000-000000000001',
          activityKind: 'PURCHASE',
          activityOccurredAt: '2026-09-24T09:00:00.000Z',
          originalQuantity: '9007199254740993',
          storeId: '30000000-0000-4000-8000-000000000001',
          storeName: 'Alpha Centre',
        },
      },
    ],
    nextCursor: 'next',
  },
};

describe('Customer loyalty presentation', () => {
  it('preserves bigint decimal strings and deduplicates stable ledger pages', () => {
    const merged = mergeLoyaltyHistory(
      base,
      {
        ...base,
        balance: '9007199254740994',
        history: {
          items: [
            base.history.items[0]!,
            { ...base.history.items[0]!, ledgerEntryId: '10000000-0000-4000-8000-000000000002' },
          ],
          nextCursor: null,
        },
      },
      true,
    );
    expect(merged.balance).toBe('9007199254740994');
    expect(merged.history.items).toHaveLength(2);
    expect(merged.history.nextCursor).toBeNull();
  });

  it('renders structured compensation provenance without exposing a source key', () => {
    const adjustment = {
      ...base.history.items[0]!,
      entryKind: 'DEBIT' as const,
      quantity: '-3',
      source: {
        kind: 'ADJUSTMENT' as const,
        adjustmentId: '40000000-0000-4000-8000-000000000001',
        adjustmentKind: 'RETURN' as const,
        activityId: '20000000-0000-4000-8000-000000000001',
        activityKind: 'PURCHASE' as const,
        activityOccurredAt: '2026-09-24T09:00:00.000Z',
        originalQuantity: '10',
        storeId: '30000000-0000-4000-8000-000000000001',
        storeName: 'Alpha Centre',
      },
    };
    expect(historySourceLabel(adjustment)).toContain('Retour de l’activité');
    expect(historySourceLabel(adjustment)).toContain('Alpha Centre');
    expect(historySourceLabel(adjustment)).not.toContain('adjustment:');
    expect(loyaltyUnitLabel(base.unit)).toBe('points');
  });
});
