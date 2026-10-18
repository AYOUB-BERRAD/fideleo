import type { Pool } from 'pg';
import type {
  EmailDeliveryLookupResult,
  EmailDeliverySendResult,
  EmailDeliveryCallbackEvent,
} from '@fideleo/domain';

export interface ClaimedEmailDelivery {
  id: string;
  tenantId: string;
  campaignId: string;
  campaignVersion: number;
  membershipId: string;
  providerKey: string;
  fencingToken: number;
  action: 'ADMIT' | 'RECONCILE';
}

interface ClaimRow {
  id: string;
  tenant_id: string;
  campaign_id: string;
  campaign_version: number;
  membership_id: string;
  provider_key: string;
  fencing_token: string;
  action: ClaimedEmailDelivery['action'];
}

export interface EmailDeliveryRepository {
  claim(
    owner: string,
    stamp: Date,
    leaseMs: number,
    limit: number,
  ): Promise<ClaimedEmailDelivery[]>;
  admit(
    claim: ClaimedEmailDelivery,
    owner: string,
    stamp: Date,
  ): Promise<'READY' | 'BLOCKED' | 'DEFERRED'>;
  completeSend(
    claim: ClaimedEmailDelivery,
    owner: string,
    stamp: Date,
    result: EmailDeliverySendResult,
  ): Promise<string>;
  completeReconciliation(
    claim: ClaimedEmailDelivery,
    owner: string,
    stamp: Date,
    result: EmailDeliveryLookupResult,
  ): Promise<string>;
}

export class PostgresEmailDeliveryRepository implements EmailDeliveryRepository {
  constructor(private readonly pool: Pool) {}

  async claim(owner: string, stamp: Date, leaseMs: number, limit: number) {
    const result = await this.pool.query<ClaimRow>(
      'SELECT * FROM fideleo_claim_email_deliveries($1,$2,$3,$4)',
      [owner, stamp, leaseMs, limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      campaignId: row.campaign_id,
      campaignVersion: row.campaign_version,
      membershipId: row.membership_id,
      providerKey: row.provider_key,
      fencingToken: Number(row.fencing_token),
      action: row.action,
    }));
  }

  async admit(claim: ClaimedEmailDelivery, owner: string, stamp: Date) {
    const result = await this.pool.query<{ decision: 'READY' | 'BLOCKED' | 'DEFERRED' }>(
      'SELECT decision FROM fideleo_admit_email_delivery($1,$2,$3,$4)',
      [claim.id, owner, claim.fencingToken, stamp],
    );
    return result.rows[0]!.decision;
  }

  async completeSend(
    claim: ClaimedEmailDelivery,
    owner: string,
    stamp: Date,
    result: EmailDeliverySendResult,
  ) {
    const observed = result.outcome === 'OBSERVED' ? result : null;
    const rejected = result.outcome === 'REJECTED' ? result : null;
    const completed = await this.pool.query<{ status: string }>(
      'SELECT fideleo_complete_email_send($1,$2,$3,$4,$5,$6,$7,$8,$9) AS status',
      [
        claim.id,
        owner,
        claim.fencingToken,
        stamp,
        result.outcome,
        observed?.status ?? null,
        observed?.providerReference ?? null,
        result.outcome === 'OBSERVED' ? null : result.code,
        rejected?.retryable ?? false,
      ],
    );
    return completed.rows[0]!.status;
  }

  async completeReconciliation(
    claim: ClaimedEmailDelivery,
    owner: string,
    stamp: Date,
    result: EmailDeliveryLookupResult,
  ) {
    const observed = result.outcome === 'OBSERVED' ? result : null;
    const completed = await this.pool.query<{ status: string }>(
      'SELECT fideleo_complete_email_reconciliation($1,$2,$3,$4,$5,$6,$7,$8) AS status',
      [
        claim.id,
        owner,
        claim.fencingToken,
        stamp,
        result.outcome,
        observed?.status ?? null,
        observed?.providerReference ?? null,
        result.outcome === 'UNKNOWN' ? result.code : null,
      ],
    );
    return completed.rows[0]!.status;
  }
}

export interface EmailDeliveryCallback extends EmailDeliveryCallbackEvent {
  tenantId: string;
}

/** Internal callback persistence primitive only; Phase A intentionally exposes no HTTP route. */
export async function recordEmailDeliveryCallback(
  pool: Pool,
  callback: EmailDeliveryCallback,
): Promise<boolean> {
  const result = await pool.query<{ recorded: boolean }>(
    'SELECT fideleo_record_email_callback($1,$2,$3,$4,$5,$6) AS recorded',
    [
      callback.tenantId,
      callback.providerKey,
      callback.providerEventId,
      callback.status,
      callback.providerReference,
      callback.observedAt,
    ],
  );
  return result.rows[0]!.recorded;
}
