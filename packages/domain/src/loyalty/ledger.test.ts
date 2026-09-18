import { describe, expect, it } from 'vitest';
import {
  assertSpendable,
  createLedgerEntry,
  createLoyaltyAccount,
  deriveLoyaltyPosition,
  reconstituteLoyaltyAccount,
} from './ledger';

const now = new Date('2026-09-16T12:00:00.000Z');

describe('loyalty ledger', () => {
  it('derives available and debt and refuses spending while indebted', () => {
    expect(deriveLoyaltyPosition(2n)).toEqual({ balance: 2n, available: 2n, debt: 0n });
    expect(deriveLoyaltyPosition(-5n)).toEqual({ balance: -5n, available: 0n, debt: 5n });
    expect(deriveLoyaltyPosition(7n, 4n)).toEqual({
      balance: 7n,
      activeHolds: 4n,
      available: 3n,
      debt: 0n,
    });
    expect(assertSpendable(2n, 2n)).toEqual({ balance: 2n, available: 2n, debt: 0n });
    expect(() => assertSpendable(-5n, 1n)).toThrowError(
      expect.objectContaining({ code: 'LOYALTY_DEBT_OUTSTANDING' }),
    );
    expect(() => assertSpendable(2n, 3n)).toThrowError(
      expect.objectContaining({ code: 'LOYALTY_INSUFFICIENT_AVAILABLE' }),
    );
    expect(assertSpendable(10n, 7n, 3n)).toEqual({
      balance: 10n,
      activeHolds: 7n,
      available: 3n,
      debt: 0n,
    });
    expect(() => assertSpendable(10n, 7n, 4n)).toThrowError(
      expect.objectContaining({ code: 'LOYALTY_INSUFFICIENT_AVAILABLE' }),
    );
    expect(() => assertSpendable(-1n, 0n, 1n)).toThrowError(
      expect.objectContaining({ code: 'LOYALTY_DEBT_OUTSTANDING' }),
    );
  });

  it('creates POINTS and VISITS accounts with bigint projections', () => {
    const points = createLoyaltyAccount({
      id: 'points-account',
      tenantId: 'tenant',
      membershipId: 'membership-points',
      programId: 'program-points',
      unit: 'POINTS',
      now,
    });
    const visits = createLoyaltyAccount({
      id: 'visits-account',
      tenantId: 'tenant',
      membershipId: 'membership-visits',
      programId: 'program-visits',
      unit: 'VISITS',
      now,
    });
    expect(points).toMatchObject({ unit: 'POINTS', balance: 0n, version: 0n });
    expect(visits).toMatchObject({ unit: 'VISITS', balance: 0n, version: 0n });
  });

  it('preserves arbitrary bigint quantities exactly', () => {
    const quantity = BigInt(Number.MAX_SAFE_INTEGER) + 123_456_789n;
    const entry = createLedgerEntry({
      id: 'entry',
      tenantId: 'tenant',
      accountId: 'account',
      entryKind: 'CREDIT',
      quantity,
      sourceKey: 'activity:large-units',
      occurredAt: now,
      recordedAt: now,
    });
    const account = reconstituteLoyaltyAccount({
      ...createLoyaltyAccount({
        id: 'account',
        tenantId: 'tenant',
        membershipId: 'membership',
        programId: 'program',
        unit: 'POINTS',
        now,
      }),
      balance: quantity,
      version: 1n,
    });
    expect(entry.quantity).toBe(quantity);
    expect(account.balance).toBe(quantity);
    expect(entry.quantity.toString()).toBe('9007199378197780');
  });

  it('enforces kind signs, non-zero quantities, stable source keys, and timestamps', () => {
    const base = {
      id: 'entry',
      tenantId: 'tenant',
      accountId: 'account',
      sourceKey: 'activity:1',
      occurredAt: now,
      recordedAt: now,
    };
    expect(() => createLedgerEntry({ ...base, entryKind: 'CREDIT', quantity: 0n })).toThrow();
    expect(() => createLedgerEntry({ ...base, entryKind: 'CREDIT', quantity: -1n })).toThrow();
    expect(() => createLedgerEntry({ ...base, entryKind: 'DEBIT', quantity: 1n })).toThrow();
    expect(() =>
      createLedgerEntry({ ...base, entryKind: 'CREDIT', quantity: 1n, sourceKey: ' unstable ' }),
    ).toThrow();
    expect(() =>
      createLedgerEntry({
        ...base,
        entryKind: 'CREDIT',
        quantity: 1n,
        recordedAt: new Date(now.getTime() - 1),
      }),
    ).toThrow();
  });
});
