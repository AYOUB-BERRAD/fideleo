import { createHash, randomUUID } from 'node:crypto';
import { parsePosEventV1 } from '@fideleo/contracts';
import { ActivityError, LoyaltyAdjustmentError, type PosEventV1 } from '@fideleo/domain';
import type { Pool } from 'pg';
import { PostgresActivityCommandGateway } from './activities';
import { PostgresLoyaltyAdjustmentCommandGateway } from './loyalty-adjustments';
import { withTenantTransaction } from './tenant-context';

export const posInboxWaitReasons = [
  'STORE_MAPPING_REQUIRED',
  'MEMBER_MAPPING_REQUIRED',
  'MEMBER_REFERENCE_MISSING',
  'ORIGINAL_SALE_NOT_FOUND',
  'SALE_REFERENCE_CONFLICT',
  'RETURN_MEMBER_MISMATCH',
  'RETURN_CURRENCY_MISMATCH',
  'RETURN_AMOUNT_EXCEEDS_SALE',
  'PARTIAL_RETURN_REQUIRES_LOYALTY_DECISION',
  'STORE_NOT_OPERATIONAL',
  'MEMBERSHIP_NOT_ELIGIBLE',
  'POS_EVENT_PROCESSING_CONFLICT',
] as const;
export type PosInboxWaitReason = (typeof posInboxWaitReasons)[number];

export interface ClaimedPosInbox {
  inboxId: string;
  tenantId: string;
  connectionId: string;
  event: PosEventV1;
  receivedAt: Date;
  leaseToken: string;
}

interface ClaimRow {
  inbox_id: string;
  tenant_id: string;
  connection_id: string;
  event_payload: unknown;
  received_at: Date;
  lease_token: string;
}

interface ContextRow {
  store_id: string | null;
  store_status: string | null;
  membership_id: string | null;
  membership_status: string | null;
  sale_activity_id: string | null;
  sale_membership_id: string | null;
  sale_store_id: string | null;
  sale_observed_minor: string | null;
  sale_currency: string | null;
  sale_earned_quantity: string | null;
  sale_reversed_quantity: string;
}

export function posBusinessSource(
  kind: 'sale' | 'visit' | 'return',
  connectionId: string,
  reference: string,
): string {
  const framed = `${connectionId.length}:${connectionId}${reference.length}:${reference}`;
  return `pos-${kind}:v1:${createHash('sha256').update(framed).digest('hex')}`;
}

export class PostgresPosInboxRepository {
  constructor(
    private readonly workerPool: Pool,
    private readonly runtimePool: Pool,
    private readonly uuid: () => string = randomUUID,
  ) {}

  async claim(input: {
    owner: string;
    now: Date;
    leaseMs: number;
    limit: number;
  }): Promise<ClaimedPosInbox[]> {
    const result = await this.workerPool.query<ClaimRow>(
      `SELECT * FROM fideleo_claim_pos_inbox($1,$2,$3::interval,$4)`,
      [input.owner, input.now, `${input.leaseMs} milliseconds`, input.limit],
    );
    return result.rows.map((row) => ({
      inboxId: row.inbox_id,
      tenantId: row.tenant_id,
      connectionId: row.connection_id,
      event: parsePosEventV1(row.event_payload),
      receivedAt: row.received_at,
      leaseToken: row.lease_token,
    }));
  }

  context(claim: ClaimedPosInbox): Promise<ContextRow | null> {
    return withTenantTransaction(this.runtimePool, claim.tenantId, async (client) => {
      const result = await client.query<ContextRow>(
        `SELECT * FROM fideleo_pos_processing_context($1,$2,$3)`,
        [claim.tenantId, claim.inboxId, claim.leaseToken],
      );
      return result.rows[0] ?? null;
    });
  }

  wait(
    claim: ClaimedPosInbox,
    status: 'WAITING_MAPPING' | 'WAITING_RECONCILIATION',
    reason: PosInboxWaitReason,
    now: Date,
  ): Promise<boolean> {
    return withTenantTransaction(this.runtimePool, claim.tenantId, async (client) => {
      const result = await client.query<{ fideleo_wait_pos_inbox: boolean }>(
        `SELECT fideleo_wait_pos_inbox($1,$2,$3,$4,$5,$6,$7)`,
        [claim.tenantId, claim.inboxId, claim.leaseToken, status, reason, this.uuid(), now],
      );
      return result.rows[0]?.fideleo_wait_pos_inbox ?? false;
    });
  }

  retry(claim: ClaimedPosInbox, availableAt: Date, code: string): Promise<boolean> {
    return withTenantTransaction(this.runtimePool, claim.tenantId, async (client) => {
      const result = await client.query<{ fideleo_retry_pos_inbox: boolean }>(
        `SELECT fideleo_retry_pos_inbox($1,$2,$3,$4,$5)`,
        [claim.tenantId, claim.inboxId, claim.leaseToken, availableAt, code],
      );
      return result.rows[0]?.fideleo_retry_pos_inbox ?? false;
    });
  }

  processed(
    claim: ClaimedPosInbox,
    now: Date,
    activityId: string | null,
    adjustmentId: string | null,
  ): Promise<boolean> {
    return withTenantTransaction(this.runtimePool, claim.tenantId, async (client) => {
      const result = await client.query<{ fideleo_mark_pos_inbox_processed: boolean }>(
        `SELECT fideleo_mark_pos_inbox_processed($1,$2,$3,$4,$5,$6)`,
        [claim.tenantId, claim.inboxId, claim.leaseToken, activityId, adjustmentId, now],
      );
      return result.rows[0]?.fideleo_mark_pos_inbox_processed ?? false;
    });
  }

  linkSale(
    claim: ClaimedPosInbox,
    activityId: string,
    saleRef: string,
    observedMinor: string,
    currency: string,
    now: Date,
  ): Promise<'LINKED' | 'REPLAY' | 'CONFLICT' | 'LEASE_LOST'> {
    return withTenantTransaction(this.runtimePool, claim.tenantId, async (client) => {
      const result = await client.query<{
        fideleo_link_pos_sale: 'LINKED' | 'REPLAY' | 'CONFLICT' | 'LEASE_LOST';
      }>(`SELECT fideleo_link_pos_sale($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
        claim.tenantId,
        this.uuid(),
        claim.inboxId,
        claim.leaseToken,
        activityId,
        saleRef,
        observedMinor,
        currency,
        now,
      ]);
      return result.rows[0]!.fideleo_link_pos_sale;
    });
  }
}

export interface PosInboxBatchResult {
  claimed: number;
  processed: number;
  waiting: number;
  retried: number;
}

export class PostgresPosInboxProcessor {
  private readonly activities: PostgresActivityCommandGateway;
  private readonly adjustments: PostgresLoyaltyAdjustmentCommandGateway;

  constructor(
    private readonly repository: PostgresPosInboxRepository,
    runtimePool: Pool,
    private readonly options: {
      leaseOwner: string;
      leaseMs: number;
      retryMs: number;
      batchSize: number;
      now?: () => Date;
    },
  ) {
    this.activities = new PostgresActivityCommandGateway(runtimePool);
    this.adjustments = new PostgresLoyaltyAdjustmentCommandGateway(runtimePool);
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private async waiting(
    claim: ClaimedPosInbox,
    status: 'WAITING_MAPPING' | 'WAITING_RECONCILIATION',
    reason: PosInboxWaitReason,
  ): Promise<'waiting'> {
    await this.repository.wait(claim, status, reason, this.now());
    return 'waiting';
  }

  private async processActivity(
    claim: ClaimedPosInbox,
    context: ContextRow,
  ): Promise<'processed' | 'waiting'> {
    const event = claim.event;
    if (event.type === 'SaleReversed') throw new Error('Unexpected POS event type.');
    if (!context.store_id) return this.waiting(claim, 'WAITING_MAPPING', 'STORE_MAPPING_REQUIRED');
    if (context.store_status !== 'ACTIVE')
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'STORE_NOT_OPERATIONAL');
    const memberRef = event.payload.externalMemberRef;
    if (!memberRef)
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'MEMBER_REFERENCE_MISSING');
    if (!context.membership_id)
      return this.waiting(claim, 'WAITING_MAPPING', 'MEMBER_MAPPING_REQUIRED');
    if (context.membership_status !== 'ACTIVE')
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'MEMBERSHIP_NOT_ELIGIBLE');

    const isSale = event.type === 'SaleObserved';
    const reference = isSale ? event.payload.saleRef : event.payload.visitRef;
    const result = await this.activities.record({
      tenantId: claim.tenantId,
      idempotencyKey: `pos-inbox:${claim.inboxId}`,
      requestId: claim.inboxId,
      actorRef: `integration:pos:${claim.connectionId}`,
      membershipId: context.membership_id,
      storeId: context.store_id,
      kind: isSale ? 'PURCHASE' : 'VISIT',
      source: 'POS',
      sourceRef: posBusinessSource(isSale ? 'sale' : 'visit', claim.connectionId, reference),
      occurredAt: new Date(event.occurredAt),
      observedMinor: isSale ? BigInt(event.payload.amountMinor) : null,
      currency: isSale ? event.payload.currency : null,
    });
    if (isSale) {
      const linked = await this.repository.linkSale(
        claim,
        result.result.activityId,
        event.payload.saleRef,
        event.payload.amountMinor,
        event.payload.currency,
        this.now(),
      );
      if (linked === 'CONFLICT')
        return this.waiting(claim, 'WAITING_RECONCILIATION', 'SALE_REFERENCE_CONFLICT');
      if (linked === 'LEASE_LOST') return 'waiting';
    }
    await this.repository.processed(claim, this.now(), result.result.activityId, null);
    return 'processed';
  }

  private async processReturn(
    claim: ClaimedPosInbox,
    context: ContextRow,
  ): Promise<'processed' | 'waiting'> {
    const event = claim.event;
    if (event.type !== 'SaleReversed') throw new Error('Unexpected POS event type.');
    if (!context.store_id) return this.waiting(claim, 'WAITING_MAPPING', 'STORE_MAPPING_REQUIRED');
    if (context.store_status !== 'ACTIVE')
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'STORE_NOT_OPERATIONAL');
    if (
      !context.sale_activity_id ||
      !context.sale_observed_minor ||
      !context.sale_currency ||
      !context.sale_earned_quantity
    ) {
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'ORIGINAL_SALE_NOT_FOUND');
    }
    if (event.payload.externalMemberRef) {
      if (!context.membership_id)
        return this.waiting(claim, 'WAITING_MAPPING', 'MEMBER_MAPPING_REQUIRED');
      if (context.membership_id !== context.sale_membership_id)
        return this.waiting(claim, 'WAITING_RECONCILIATION', 'RETURN_MEMBER_MISMATCH');
    }
    if (event.payload.currency !== context.sale_currency)
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'RETURN_CURRENCY_MISMATCH');
    const reversed = BigInt(event.payload.reversedMinor);
    const sale = BigInt(context.sale_observed_minor);
    if (reversed > sale || (BigInt(context.sale_reversed_quantity) > 0n && reversed < sale))
      return this.waiting(claim, 'WAITING_RECONCILIATION', 'RETURN_AMOUNT_EXCEEDS_SALE');
    if (reversed < sale)
      return this.waiting(
        claim,
        'WAITING_RECONCILIATION',
        'PARTIAL_RETURN_REQUIRES_LOYALTY_DECISION',
      );

    const result = await this.adjustments.record({
      tenantId: claim.tenantId,
      idempotencyKey: `pos-inbox:${claim.inboxId}`,
      requestId: claim.inboxId,
      actorRef: `integration:pos:${claim.connectionId}`,
      activityId: context.sale_activity_id,
      kind: 'RETURN',
      sourceRef: posBusinessSource('return', claim.connectionId, event.payload.reversalRef),
      quantity: BigInt(context.sale_earned_quantity),
      reason: 'Full POS sale reversal observed.',
    });
    await this.repository.processed(
      claim,
      this.now(),
      context.sale_activity_id,
      result.result.adjustmentId,
    );
    return 'processed';
  }

  private async processOne(claim: ClaimedPosInbox): Promise<'processed' | 'waiting' | 'retried'> {
    try {
      const context = await this.repository.context(claim);
      if (!context) return 'retried';
      return claim.event.type === 'SaleReversed'
        ? await this.processReturn(claim, context)
        : await this.processActivity(claim, context);
    } catch (error) {
      if (error instanceof ActivityError) {
        const reason: PosInboxWaitReason =
          error.code === 'STORE_NOT_OPERATIONAL'
            ? 'STORE_NOT_OPERATIONAL'
            : error.code === 'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE'
              ? 'MEMBERSHIP_NOT_ELIGIBLE'
              : error.code === 'ACTIVITY_SOURCE_CONFLICT'
                ? 'SALE_REFERENCE_CONFLICT'
                : 'POS_EVENT_PROCESSING_CONFLICT';
        return this.waiting(claim, 'WAITING_RECONCILIATION', reason);
      }
      if (error instanceof LoyaltyAdjustmentError) {
        return this.waiting(
          claim,
          'WAITING_RECONCILIATION',
          error.code === 'RETURN_QUANTITY_EXCEEDS_SOURCE'
            ? 'RETURN_AMOUNT_EXCEEDS_SALE'
            : 'POS_EVENT_PROCESSING_CONFLICT',
        );
      }
      await this.repository.retry(
        claim,
        new Date(this.now().getTime() + this.options.retryMs),
        'TRANSIENT_FAILURE',
      );
      return 'retried';
    }
  }

  async processOnce(): Promise<PosInboxBatchResult> {
    const claims = await this.repository.claim({
      owner: this.options.leaseOwner,
      now: this.now(),
      leaseMs: this.options.leaseMs,
      limit: this.options.batchSize,
    });
    const outcomes = await Promise.all(claims.map((claim) => this.processOne(claim)));
    return {
      claimed: claims.length,
      processed: outcomes.filter((value) => value === 'processed').length,
      waiting: outcomes.filter((value) => value === 'waiting').length,
      retried: outcomes.filter((value) => value === 'retried').length,
    };
  }
}
