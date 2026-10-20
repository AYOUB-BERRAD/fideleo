import type { EmailDeliveryProvider, EmailDeliverySendResult } from '@fideleo/domain';
import type { ClaimedEmailDelivery, EmailDeliveryRepository } from '@fideleo/database';

export interface EmailDeliveryPollMetrics {
  claimed: number;
  ready: number;
  blocked: number;
  deferred: number;
  unknown: number;
  observed: number;
  reconciled: number;
  retried: number;
}

function isStaleDeliveryLease(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P5002';
}

export class EmailDeliveryPoller {
  constructor(
    private readonly repository: EmailDeliveryRepository,
    private readonly provider: EmailDeliveryProvider,
    private readonly options: { owner: string; leaseMs: number; batchSize: number },
    private readonly now: () => Date = () => new Date(),
  ) {}

  async processOnce(): Promise<EmailDeliveryPollMetrics> {
    const claims = await this.repository.claim(
      this.options.owner,
      this.now(),
      this.options.leaseMs,
      this.options.batchSize,
    );
    const metrics: EmailDeliveryPollMetrics = {
      claimed: claims.length,
      ready: 0,
      blocked: 0,
      deferred: 0,
      unknown: 0,
      observed: 0,
      reconciled: 0,
      retried: 0,
    };
    for (const claim of claims) {
      try {
        if (claim.action === 'ADMIT') await this.send(claim, metrics);
        else await this.reconcile(claim, metrics);
      } catch (error) {
        if (!isStaleDeliveryLease(error)) throw error;
      }
    }
    return metrics;
  }

  private async send(claim: ClaimedEmailDelivery, metrics: EmailDeliveryPollMetrics) {
    const decision = await this.repository.admit(claim, this.options.owner, this.now());
    if (decision !== 'READY') {
      metrics[decision === 'BLOCKED' ? 'blocked' : 'deferred']++;
      return;
    }
    metrics.ready++;
    let result: EmailDeliverySendResult;
    try {
      result = await this.provider.send({
        attemptId: claim.id,
        providerKey: claim.providerKey,
        tenantId: claim.tenantId,
        campaignId: claim.campaignId,
        campaignVersion: claim.campaignVersion,
        membershipId: claim.membershipId,
      });
    } catch {
      // A thrown transport error is ambiguous: never issue a blind second send.
      result = { outcome: 'UNKNOWN', code: 'PROVIDER_OUTCOME_UNKNOWN' };
    }
    const status = await this.repository.completeSend(
      claim,
      this.options.owner,
      this.now(),
      result,
    );
    this.count(status, metrics);
  }

  private async reconcile(claim: ClaimedEmailDelivery, metrics: EmailDeliveryPollMetrics) {
    metrics.reconciled++;
    let result;
    try {
      result = await this.provider.lookup({
        attemptId: claim.id,
        providerKey: claim.providerKey,
        tenantId: claim.tenantId,
        campaignId: claim.campaignId,
        campaignVersion: claim.campaignVersion,
        membershipId: claim.membershipId,
      });
    } catch {
      result = { outcome: 'UNKNOWN' as const, code: 'PROVIDER_LOOKUP_UNKNOWN' };
    }
    const status = await this.repository.completeReconciliation(
      claim,
      this.options.owner,
      this.now(),
      result,
    );
    this.count(status, metrics);
  }

  private count(status: string, metrics: EmailDeliveryPollMetrics) {
    if (status === 'UNKNOWN') metrics.unknown++;
    else if (status === 'QUEUED') metrics.retried++;
    else if (status === 'BLOCKED') metrics.blocked++;
    else if (['ACCEPTED', 'DELIVERED', 'BOUNCED', 'COMPLAINED'].includes(status))
      metrics.observed++;
  }
}
