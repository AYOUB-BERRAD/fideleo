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

export interface EmailProviderDeliveryIdentity {
  idempotencyKey: string;
  providerReference: string | null;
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

  async prepareProviderIdentity(
    claim: ClaimedEmailDelivery,
    owner: string,
    stamp: Date,
    provider: 'RESEND',
    providerAccountKey: string,
  ): Promise<EmailProviderDeliveryIdentity> {
    const result = await this.pool.query<{
      external_id: string;
      provider_reference: string | null;
    }>('SELECT * FROM fideleo_prepare_email_provider_identity($1,$2,$3,$4,$5,$6,$7)', [
      claim.tenantId,
      claim.id,
      owner,
      claim.fencingToken,
      provider,
      providerAccountKey,
      stamp,
    ]);
    return {
      idempotencyKey: result.rows[0]!.external_id,
      providerReference: result.rows[0]!.provider_reference,
    };
  }

  async recordProviderReference(
    claim: ClaimedEmailDelivery,
    owner: string,
    provider: 'RESEND',
    providerAccountKey: string,
    idempotencyKey: string,
    providerReference: string,
    stamp: Date,
  ): Promise<boolean> {
    const result = await this.pool.query<{ recorded: boolean }>(
      'SELECT fideleo_record_email_provider_reference($1,$2,$3,$4,$5,$6,$7,$8,$9) AS recorded',
      [
        claim.tenantId,
        claim.id,
        owner,
        claim.fencingToken,
        provider,
        providerAccountKey,
        idempotencyKey,
        providerReference,
        stamp,
      ],
    );
    return result.rows[0]!.recorded;
  }

  async bindProviderPayload(
    claim: ClaimedEmailDelivery,
    owner: string,
    provider: 'RESEND',
    providerAccountKey: string,
    idempotencyKey: string,
    fingerprint: string,
    stamp: Date,
  ): Promise<boolean> {
    const result = await this.pool.query<{ compatible: boolean }>(
      'SELECT fideleo_bind_email_provider_payload($1,$2,$3,$4,$5,$6,$7,$8,$9) AS compatible',
      [
        claim.tenantId,
        claim.id,
        owner,
        claim.fencingToken,
        provider,
        providerAccountKey,
        idempotencyKey,
        fingerprint,
        stamp,
      ],
    );
    return result.rows[0]!.compatible;
  }

  async findProviderIdentity(
    providerKey: string,
    provider: 'RESEND',
    providerAccountKey: string,
  ): Promise<EmailProviderDeliveryIdentity | null> {
    const result = await this.pool.query<{
      external_id: string;
      provider_reference: string | null;
    }>('SELECT * FROM fideleo_get_email_provider_identity($1,$2,$3)', [
      providerKey,
      provider,
      providerAccountKey,
    ]);
    const identity = result.rows[0];
    return identity
      ? {
          idempotencyKey: identity.external_id,
          providerReference: identity.provider_reference,
        }
      : null;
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

export async function recordResendEmailDeliveryCallback(
  pool: Pool,
  input: {
    providerAccountKey: string;
    providerReference: string;
    providerEventId: string;
    status: EmailDeliveryCallbackEvent['status'];
    observedAt: Date;
  },
): Promise<boolean> {
  const result = await pool.query<{ recorded: boolean }>(
    'SELECT fideleo_record_resend_email_callback($1,$2,$3,$4,$5) AS recorded',
    [
      input.providerAccountKey,
      input.providerReference,
      input.providerEventId,
      input.status,
      input.observedAt,
    ],
  );
  return result.rows[0]!.recorded;
}
