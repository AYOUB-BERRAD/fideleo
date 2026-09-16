import { describe, expect, it, vi } from 'vitest';
import type {
  LoyaltyAccount,
  LoyaltyLedgerRepository,
  LoyaltyLedgerTransaction,
} from '@fideleo/domain';
import { EnsureLoyaltyAccount, PostLoyaltyEntry } from './loyalty-ledger';

const now = new Date('2026-09-16T12:00:00.000Z');

function transaction(): LoyaltyLedgerTransaction {
  return {
    ensureAccount: vi.fn(async ({ candidate }) => candidate),
    findAccount: vi.fn(async () => null),
    postEntry: vi.fn(async (entry) => ({ entry, balance: entry.quantity, accountVersion: 1n })),
  };
}

function dependencies(current: LoyaltyLedgerTransaction) {
  const repository: LoyaltyLedgerRepository = {
    transaction: async <T>(
      _tenantId: string,
      operation: (value: LoyaltyLedgerTransaction) => Promise<T>,
    ) => operation(current),
  };
  return { repository, newId: () => 'generated-id', now: () => now };
}

describe('loyalty ledger application ports', () => {
  it('ensures an account through the tenant-scoped repository port', async () => {
    const current = transaction();
    const account = await new EnsureLoyaltyAccount(dependencies(current)).execute({
      tenantId: 'tenant',
      membershipId: 'membership',
      programId: 'program',
      unit: 'POINTS',
    });
    expect(account).toMatchObject<LoyaltyAccount>({
      id: 'generated-id',
      tenantId: 'tenant',
      membershipId: 'membership',
      programId: 'program',
      unit: 'POINTS',
      balance: 0n,
      version: 0n,
      createdAt: now,
      updatedAt: now,
    });
    expect(current.ensureAccount).toHaveBeenCalledOnce();
  });

  it('posts lossless bigint quantities through the canonical port', async () => {
    const current = transaction();
    const quantity = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
    const result = await new PostLoyaltyEntry(dependencies(current)).execute({
      tenantId: 'tenant',
      accountId: 'account',
      entryKind: 'CREDIT',
      quantity,
      sourceKey: 'activity:large',
      occurredAt: now,
    });
    expect(result.entry.quantity).toBe(quantity);
    expect(result.balance).toBe(quantity);
    expect(current.postEntry).toHaveBeenCalledOnce();
  });
});
