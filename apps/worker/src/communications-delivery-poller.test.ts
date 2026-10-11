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
  decision: 'READY' | 'BLOCKED' | 'DEFERRED' = 'READY';
  sendStatus = 'UNKNOWN';
  reconcileStatus = 'ACCEPTED';
  async claim() {
    return this.claims;
  }
  async admit() {
    return this.decision;
  }
  async completeSend(
    _claim: ClaimedEmailDelivery,
    _owner: string,
    _stamp: Date,
    result: EmailDeliverySendResult,
  ) {
    this.completedSend.push(result);
    return this.sendStatus;
  }
  async completeReconciliation(
    _claim: ClaimedEmailDelivery,
    _owner: string,
    _stamp: Date,
    result: EmailDeliveryLookupResult,
  ) {
    this.completedLookup.push(result);
    return this.reconcileStatus;
  }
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
});
