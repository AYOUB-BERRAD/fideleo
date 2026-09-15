import { describe, expect, it, vi } from 'vitest';
import type {
  Customer,
  CustomerDataRightsRepository,
  CustomerErasureJournalRepository,
} from '@fideleo/domain';
import {
  CloseCustomer,
  EraseCustomer,
  parseCustomerErasureJournal,
  ReplayCustomerErasures,
  RequestCustomerExport,
  serializeCustomerErasureJournal,
} from './customer-data-rights';

const now = new Date('2026-09-15T12:00:00.000Z');
const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'workos-user',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: now,
  status: 'ACTIVE',
  createdAt: now,
  updatedAt: now,
  closedAt: null,
};

function dataRightsRepository(): CustomerDataRightsRepository {
  return {
    createExportGrant: vi.fn(async (grant) => grant),
    downloadExport: vi.fn(),
    closeCustomer: vi.fn(async (_id, at) => ({
      ...customer,
      status: 'CLOSED' as const,
      updatedAt: at,
      closedAt: at,
    })),
    requestErasure: vi.fn(async (input) => ({
      schemaVersion: 1 as const,
      customerId: input.customerId,
      erasedAt: input.requestedAt,
    })),
    applyErasure: vi.fn(async () => ({
      ...customer,
      provider: 'erased',
      subject: `erased:${customer.id}`,
      verifiedEmail: `erased+${customer.id}@example.invalid`,
      status: 'CLOSED' as const,
      closedAt: now,
    })),
  };
}

describe('Customer data rights application services', () => {
  it('issues the short grant from the authenticated Customer only', async () => {
    const repository = dataRightsRepository();
    const service = new RequestCustomerExport({
      repository,
      newId: () => 'cbba852b-57e1-4ad0-b995-554d2a87db7a',
      now: () => now,
    });
    await expect(service.execute(customer)).resolves.toMatchObject({ customerId: customer.id });
    expect(repository.createExportGrant).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: customer.id }),
    );
  });

  it('closes before revoking the active provider session', async () => {
    const order: string[] = [];
    const repository = dataRightsRepository();
    vi.mocked(repository.closeCustomer).mockImplementation(async (_id, at) => {
      order.push('database');
      return { ...customer, status: 'CLOSED' as const, closedAt: at, updatedAt: at };
    });
    await new CloseCustomer({ repository, newId: vi.fn(), now: () => now }).execute(
      customer,
      async () => {
        order.push('session');
      },
    );
    expect(order).toEqual(['database', 'session']);
  });

  it('journals before provider deletion and anonymizes only after provider success', async () => {
    const order: string[] = [];
    const repository = dataRightsRepository();
    vi.mocked(repository.requestErasure).mockImplementation(async (input) => {
      order.push('journal');
      return {
        schemaVersion: 1 as const,
        customerId: input.customerId,
        erasedAt: input.requestedAt,
      };
    });
    vi.mocked(repository.applyErasure).mockImplementation(async () => {
      order.push('database');
      return { ...customer, status: 'CLOSED' as const, closedAt: now };
    });
    const provider = {
      eraseIdentity: vi.fn(async () => {
        order.push('provider');
      }),
    };
    await new EraseCustomer(
      { repository, newId: () => 'cbba852b-57e1-4ad0-b995-554d2a87db7a', now: () => now },
      provider,
    ).execute(customer);
    expect(order).toEqual(['journal', 'provider', 'database']);
    expect(provider.eraseIdentity).toHaveBeenCalledWith('workos', 'workos-user');
  });

  it('retains the journal and does not anonymize when provider deletion fails', async () => {
    const repository = dataRightsRepository();
    await expect(
      new EraseCustomer(
        { repository, newId: () => 'cbba852b-57e1-4ad0-b995-554d2a87db7a', now: () => now },
        { eraseIdentity: vi.fn().mockRejectedValue(new Error('provider unavailable')) },
      ).execute(customer),
    ).rejects.toThrow('provider unavailable');
    expect(repository.requestErasure).toHaveBeenCalledOnce();
    expect(repository.applyErasure).not.toHaveBeenCalled();
  });

  it('can retry after a database failure that follows the durable journal and provider deletion', async () => {
    const repository = dataRightsRepository();
    vi.mocked(repository.applyErasure)
      .mockRejectedValueOnce(new Error('database unavailable after provider deletion'))
      .mockResolvedValueOnce({
        ...customer,
        provider: 'erased',
        subject: `erased:${customer.id}`,
        verifiedEmail: `erased+${customer.id}@example.invalid`,
        status: 'CLOSED',
        closedAt: now,
      });
    const provider = { eraseIdentity: vi.fn().mockResolvedValue(undefined) };
    const service = new EraseCustomer(
      { repository, newId: () => crypto.randomUUID(), now: () => now },
      provider,
    );
    await expect(service.execute(customer)).rejects.toThrow('database unavailable');
    await expect(service.execute(customer)).resolves.toMatchObject({
      provider: 'erased',
      status: 'CLOSED',
    });
    expect(repository.requestErasure).toHaveBeenCalledTimes(2);
    expect(provider.eraseIdentity).toHaveBeenCalledTimes(2);
    expect(repository.applyErasure).toHaveBeenCalledTimes(2);
  });
});

describe('external Customer erasure journal', () => {
  const line = {
    schemaVersion: 1 as const,
    customerId: customer.id,
    erasedAt: now,
  };

  it('round-trips strict PII-free versioned JSONL', () => {
    const jsonl = serializeCustomerErasureJournal([line]);
    expect(jsonl).toBe(
      `{"schemaVersion":1,"customerId":"${customer.id}","erasedAt":"${now.toISOString()}"}`,
    );
    expect(jsonl).not.toMatch(/email|subject|provider|tenant/iu);
    expect(parseCustomerErasureJournal(jsonl)).toEqual([line]);
    expect(() => parseCustomerErasureJournal(`${jsonl.slice(0, -1)},"email":"x"}`)).toThrow();
  });

  it('continues past a missing Customer and keeps replay idempotence in the repository', async () => {
    const repository: CustomerErasureJournalRepository = {
      listAppliedErasures: vi.fn(),
      replayErasure: vi
        .fn()
        .mockResolvedValueOnce({ customerId: customer.id, kind: 'MISSING' })
        .mockResolvedValueOnce({ customerId: customer.id, kind: 'APPLIED' }),
    };
    const replay = new ReplayCustomerErasures(repository, () => crypto.randomUUID());
    const jsonl = `${serializeCustomerErasureJournal([line])}\n${serializeCustomerErasureJournal([line])}`;
    await expect(replay.execute(jsonl)).resolves.toEqual([
      { customerId: customer.id, kind: 'MISSING' },
      { customerId: customer.id, kind: 'APPLIED' },
    ]);
  });
});
