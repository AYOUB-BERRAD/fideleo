import { describe, expect, it } from 'vitest';
import {
  DeterministicEmailDeliverySimulator,
  type EmailDeliveryLookupResult,
  type EmailDeliverySendResult,
} from '@fideleo/domain';
import type { ClaimedEmailDelivery, EmailDeliveryRepository } from '@fideleo/database';
import { EmailDeliveryPoller } from './communications-delivery-poller';

const claim: ClaimedEmailDelivery = {
  id: 'attempt',
  tenantId: 'tenant',
  campaignId: 'campaign',
  campaignVersion: 1,
  membershipId: 'membership',
  providerKey: 'opaque-key',
  fencingToken: 7,
  action: 'ADMIT',
};

class MemoryRepository implements EmailDeliveryRepository {
  claims: ClaimedEmailDelivery[] = [claim];
  completedSend: EmailDeliverySendResult[] = [];
  completedLookup: EmailDeliveryLookupResult[] = [];
  admitErrors = new Map<string, Error>();
  completeSendErrors = new Map<string, Error>();
  reconciliationErrors = new Map<string, Error>();
  decision: 'READY' | 'BLOCKED' | 'DEFERRED' = 'READY';
  sendStatus = 'UNKNOWN';
  reconcileStatus = 'ACCEPTED';
  async claim() {
    return this.claims;
  }
  async admit(current: ClaimedEmailDelivery) {
    const error = this.admitErrors.get(current.id);
    if (error) throw error;
    return this.decision;
  }
  async completeSend(
    _claim: ClaimedEmailDelivery,
    _owner: string,
    _stamp: Date,
    result: EmailDeliverySendResult,
  ) {
    const error = this.completeSendErrors.get(_claim.id);
    if (error) throw error;
    this.completedSend.push(result);
    return this.sendStatus;
  }
  async completeReconciliation(
    _claim: ClaimedEmailDelivery,
    _owner: string,
    _stamp: Date,
    result: EmailDeliveryLookupResult,
  ) {
    const error = this.reconciliationErrors.get(_claim.id);
    if (error) throw error;
    this.completedLookup.push(result);
    return this.reconcileStatus;
  }
}

function postgresError(code: string): Error & { code: string } {
  return Object.assign(new Error(`PostgreSQL ${code}`), { code });
}

describe('email delivery poller', () => {
  it('persists UNKNOWN after an ambiguous acceptance and reconciles without a second send', async () => {
    const repository = new MemoryRepository();
    const provider = new DeterministicEmailDeliverySimulator('ACCEPT_THEN_TIMEOUT');
    const poller = new EmailDeliveryPoller(
      repository,
      provider,
      { owner: 'owner', leaseMs: 30_000, batchSize: 10 },
      () => new Date('2026-10-11T12:00:00Z'),
    );
    await expect(poller.processOnce()).resolves.toMatchObject({ unknown: 1 });
    expect(repository.completedSend[0]).toMatchObject({ outcome: 'UNKNOWN' });

    repository.claims = [{ ...claim, action: 'RECONCILE', fencingToken: 8 }];
    await expect(poller.processOnce()).resolves.toMatchObject({ observed: 1 });
    expect(repository.completedLookup[0]).toMatchObject({
      outcome: 'OBSERVED',
      status: 'ACCEPTED',
    });
    expect(provider.sendCount(claim.providerKey)).toBe(1);
  });

  it('does not call the provider when admission fails closed', async () => {
    const repository = new MemoryRepository();
    repository.decision = 'BLOCKED';
    const provider = new DeterministicEmailDeliverySimulator();
    const metrics = await new EmailDeliveryPoller(repository, provider, {
      owner: 'owner',
      leaseMs: 30_000,
      batchSize: 10,
    }).processOnce();
    expect(metrics.blocked).toBe(1);
    expect(provider.sendCount(claim.providerKey)).toBe(0);
  });

  it('ignores a lease lost during admission without calling the provider', async () => {
    const repository = new MemoryRepository();
    repository.admitErrors.set(claim.id, postgresError('P5002'));
    const provider = new DeterministicEmailDeliverySimulator();

    await expect(
      new EmailDeliveryPoller(repository, provider, {
        owner: 'owner',
        leaseMs: 30_000,
        batchSize: 10,
      }).processOnce(),
    ).resolves.toMatchObject({ claimed: 1, ready: 0 });
    expect(provider.sendCount(claim.providerKey)).toBe(0);
  });

  it('ignores a lease lost while completing a send without sending twice', async () => {
    const repository = new MemoryRepository();
    repository.completeSendErrors.set(claim.id, postgresError('P5002'));
    const provider = new DeterministicEmailDeliverySimulator();

    await expect(
      new EmailDeliveryPoller(repository, provider, {
        owner: 'owner',
        leaseMs: 30_000,
        batchSize: 10,
      }).processOnce(),
    ).resolves.toMatchObject({ claimed: 1, ready: 1 });
    expect(provider.sendCount(claim.providerKey)).toBe(1);
  });

  it('ignores a lease lost while completing reconciliation', async () => {
    const repository = new MemoryRepository();
    const reconciliationClaim = { ...claim, action: 'RECONCILE' as const };
    repository.claims = [reconciliationClaim];
    repository.reconciliationErrors.set(claim.id, postgresError('P5002'));
    const provider = new DeterministicEmailDeliverySimulator();

    await expect(
      new EmailDeliveryPoller(repository, provider, {
        owner: 'owner',
        leaseMs: 30_000,
        batchSize: 10,
      }).processOnce(),
    ).resolves.toMatchObject({ claimed: 1, reconciled: 1 });
    expect(provider.sendCount(claim.providerKey)).toBe(0);
  });

  it('continues a mixed batch after a stale claim', async () => {
    const repository = new MemoryRepository();
    const staleClaim = { ...claim, id: 'stale-attempt', providerKey: 'stale-key' };
    const validClaim = { ...claim, id: 'valid-attempt', providerKey: 'valid-key' };
    repository.claims = [staleClaim, validClaim];
    repository.admitErrors.set(staleClaim.id, postgresError('P5002'));
    const provider = new DeterministicEmailDeliverySimulator();

    await expect(
      new EmailDeliveryPoller(repository, provider, {
        owner: 'owner',
        leaseMs: 30_000,
        batchSize: 10,
      }).processOnce(),
    ).resolves.toMatchObject({ claimed: 2, ready: 1, observed: 0 });
    expect(provider.sendCount(staleClaim.providerKey)).toBe(0);
    expect(provider.sendCount(validClaim.providerKey)).toBe(1);
  });

  it('keeps unexpected PostgreSQL errors fatal', async () => {
    const repository = new MemoryRepository();
    const failure = postgresError('23505');
    repository.admitErrors.set(claim.id, failure);

    await expect(
      new EmailDeliveryPoller(repository, new DeterministicEmailDeliverySimulator(), {
        owner: 'owner',
        leaseMs: 30_000,
        batchSize: 10,
      }).processOnce(),
    ).rejects.toBe(failure);
  });
});
