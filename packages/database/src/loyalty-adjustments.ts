import { randomUUID } from 'node:crypto';
import { loyaltyAdjustmentResponseSchema, type LoyaltyAdjustedEventV1 } from '@fideleo/contracts';
import {
  createActivityReversal,
  createLedgerEntry,
  createLoyaltyAdjustmentResult,
  LoyaltyAdjustmentError,
  reconstituteActivityReversal,
  type ActivityReversal,
  type CorrectableActivity,
  type LoyaltyAdjustmentCommandGateway,
  type LoyaltyAdjustmentResult,
  type LoyaltyUnit,
  type RecordLoyaltyAdjustmentCommand,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresAsyncCommandExecutor, type JsonValue } from './async-reliability';
import { PostgresLoyaltyLedgerTransaction } from './loyalty-ledger';
import { reevaluateMembershipTierIfAvailable } from './tiers';
import { processReversalChallengesIfAvailable } from './challenges';
import { processReversalStreaksIfAvailable } from './streaks';
import { withTenantTransaction } from './tenant-context';

interface ReversalRow {
  id: string;
  tenant_id: string;
  activity_id: string;
  account_id: string;
  ledger_entry_id: string;
  kind: ActivityReversal['kind'];
  source_ref: string;
  quantity: string;
  reason: string;
  actor_ref: string;
  occurred_at: Date;
  recorded_at: Date;
  idempotency_record_id?: string;
}

interface AdjustmentSourceRow {
  activity_id: string;
  membership_id: string;
  store_id: string;
  account_id: string;
  unit: LoyaltyUnit;
  earned_quantity: string;
}

export type LoyaltyAdjustmentFailurePoint = 'after-reversal' | 'after-ledger' | 'after-outbox';

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapAdjustmentError(error: unknown): never {
  switch (postgresErrorCode(error)) {
    case 'P3201':
      throw new LoyaltyAdjustmentError(
        'ADJUSTMENT_INVALID',
        'Loyalty adjustment input is invalid.',
      );
    case 'P3202':
      throw new LoyaltyAdjustmentError(
        'RETURN_QUANTITY_EXCEEDS_SOURCE',
        'Cumulative adjustment quantity exceeds the Activity gain.',
      );
    case 'P3203':
      throw new LoyaltyAdjustmentError(
        'ADJUSTMENT_ACTIVITY_NOT_FOUND',
        'Accepted Activity was not found.',
      );
    default:
      throw error;
  }
}

function toReversal(row: ReversalRow): ActivityReversal {
  return reconstituteActivityReversal({
    id: row.id,
    tenantId: row.tenant_id,
    activityId: row.activity_id,
    accountId: row.account_id,
    ledgerEntryId: row.ledger_entry_id,
    kind: row.kind,
    sourceRef: row.source_ref,
    quantity: BigInt(row.quantity),
    reason: row.reason,
    actorRef: row.actor_ref,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
  });
}

const reversalColumns = `reversal.id, reversal.tenant_id, reversal.activity_id,
  reversal.account_id, reversal.ledger_entry_id, reversal.kind, reversal.source_ref,
  reversal.quantity, reversal.reason, reversal.actor_ref, reversal.occurred_at,
  reversal.recorded_at`;

async function findBySource(
  client: PoolClient,
  sourceRef: string,
): Promise<(ReversalRow & { idempotency_record_id: string }) | null> {
  const found = await client.query<ReversalRow & { idempotency_record_id: string }>(
    `SELECT ${reversalColumns}, event.idempotency_record_id
     FROM activity_reversal reversal
     JOIN outbox_event event
       ON event.tenant_id = reversal.tenant_id
      AND event.aggregate_type = 'activity-reversal'
      AND event.aggregate_id = reversal.id
      AND event.aggregate_version = 1
      AND event.event_type = 'loyalty.adjusted'
     WHERE reversal.source_ref = $1`,
    [sourceRef],
  );
  return found.rows[0] ?? null;
}

function sameSourceContent(
  existing: ActivityReversal,
  command: RecordLoyaltyAdjustmentCommand,
): boolean {
  return (
    existing.activityId === command.activityId &&
    existing.kind === command.kind &&
    existing.sourceRef === command.sourceRef &&
    existing.quantity === command.quantity &&
    existing.reason === command.reason
  );
}

async function findAdjustmentSource(
  client: PoolClient,
  activityId: string,
): Promise<AdjustmentSourceRow | null> {
  const source = await client.query<AdjustmentSourceRow>(
    `SELECT activity.id AS activity_id, activity.membership_id, activity.store_id, account.id AS account_id,
            activity.unit, activity.earned_quantity
     FROM activity
     JOIN program_version version
       ON version.tenant_id = activity.tenant_id AND version.id = activity.program_version_id
     JOIN loyalty_account account
       ON account.tenant_id = activity.tenant_id
      AND account.membership_id = activity.membership_id
      AND account.program_id = version.program_id
      AND account.unit = activity.unit
     WHERE activity.id = $1 AND activity.status = 'ACCEPTED'`,
    [activityId],
  );
  return source.rows[0] ?? null;
}

export class PostgresLoyaltyAdjustmentCommandGateway implements LoyaltyAdjustmentCommandGateway {
  private readonly executor: PostgresAsyncCommandExecutor;

  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
    private readonly failureHook?: (
      point: LoyaltyAdjustmentFailurePoint,
      client: PoolClient,
    ) => Promise<void>,
  ) {
    this.executor = new PostgresAsyncCommandExecutor(pool, now, uuid);
  }

  listCorrectableActivities(
    tenantId: string,
    membershipId: string,
    storeIds: readonly string[] | null,
  ): Promise<readonly CorrectableActivity[] | null> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const member = await client.query(`SELECT 1 FROM membership WHERE id = $1`, [membershipId]);
      if (member.rows.length === 0) return null;
      const found = await client.query<{
        id: string;
        kind: CorrectableActivity['kind'];
        source: CorrectableActivity['source'];
        store_id: string;
        store_name: string;
        occurred_at: Date;
        unit: LoyaltyUnit;
        earned_quantity: string;
        remaining_quantity: string;
      }>(
        `SELECT activity.id, activity.kind, activity.source, activity.store_id,
                store.name AS store_name, activity.occurred_at, activity.unit,
                activity.earned_quantity::text AS earned_quantity,
                (activity.earned_quantity - COALESCE(reversed.quantity, 0))::text
                  AS remaining_quantity
         FROM activity
         JOIN store ON store.tenant_id = activity.tenant_id AND store.id = activity.store_id
         LEFT JOIN LATERAL (
           SELECT sum(reversal.quantity) AS quantity FROM activity_reversal reversal
           WHERE reversal.tenant_id = activity.tenant_id AND reversal.activity_id = activity.id
         ) reversed ON true
         WHERE activity.membership_id = $1 AND activity.status = 'ACCEPTED'
           AND ($2::uuid[] IS NULL OR activity.store_id = ANY($2::uuid[]))
         ORDER BY activity.occurred_at DESC, activity.id DESC
         LIMIT 20`,
        [membershipId, storeIds],
      );
      return found.rows.map((row) => ({
        activityId: row.id,
        kind: row.kind,
        source: row.source,
        storeId: row.store_id,
        storeName: row.store_name,
        occurredAt: row.occurred_at,
        unit: row.unit,
        earnedQuantity: row.earned_quantity,
        remainingQuantity: row.remaining_quantity,
      }));
    });
  }

  findActivityStore(tenantId: string, activityId: string): Promise<string | null> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query<{ store_id: string }>(
        `SELECT store_id FROM activity WHERE id = $1 AND status = 'ACCEPTED'`,
        [activityId],
      );
      return result.rows[0]?.store_id ?? null;
    });
  }

  private async replayExisting(
    client: PoolClient,
    command: RecordLoyaltyAdjustmentCommand,
    replayFrom: (id: string, aggregateId: string) => Promise<JsonValue>,
  ): Promise<LoyaltyAdjustmentResult | null> {
    const row = await findBySource(client, command.sourceRef);
    if (!row) return null;
    if (!sameSourceContent(toReversal(row), command)) {
      throw new LoyaltyAdjustmentError(
        'ADJUSTMENT_SOURCE_CONFLICT',
        'The durable adjustment source already has different business content.',
      );
    }
    return loyaltyAdjustmentResponseSchema.parse(
      await replayFrom(row.idempotency_record_id, row.id),
    );
  }

  async record(
    command: RecordLoyaltyAdjustmentCommand,
  ): Promise<{ replayed: boolean; result: LoyaltyAdjustmentResult }> {
    const validatedRequest = {
      activityId: command.activityId,
      kind: command.kind,
      sourceRef: command.sourceRef,
      quantity: command.quantity.toString(),
      reason: command.reason,
    };
    const execution = await this.executor.execute<LoyaltyAdjustmentResult>({
      tenantId: command.tenantId,
      commandName: 'loyalty.adjust.v1',
      idempotencyKey: `${command.actorRef}:${command.idempotencyKey}`,
      validatedRequest,
      execute: async (context) => {
        await context.client.query(
          `SELECT pg_advisory_xact_lock(
             hashtextextended(jsonb_build_array($1::text, $2::text)::text, 0)
           )`,
          [command.tenantId, command.sourceRef],
        );
        const replay = await this.replayExisting(context.client, command, context.replayFrom);
        if (replay) return replay;

        const source = await findAdjustmentSource(context.client, command.activityId);
        if (!source) {
          throw new LoyaltyAdjustmentError(
            'ADJUSTMENT_ACTIVITY_NOT_FOUND',
            'Accepted Activity was not found.',
          );
        }
        const recordedAt = this.now();
        const reversal = createActivityReversal({
          id: this.uuid(),
          tenantId: command.tenantId,
          activityId: source.activity_id,
          accountId: source.account_id,
          ledgerEntryId: this.uuid(),
          kind: command.kind,
          sourceRef: command.sourceRef,
          quantity: command.quantity,
          reason: command.reason,
          actorRef: command.actorRef,
          occurredAt: recordedAt,
          recordedAt,
        });

        let inserted: boolean;
        try {
          const stored = await context.client.query<{ inserted: boolean }>(
            `SELECT fideleo_insert_activity_reversal(
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
             ) AS inserted`,
            [
              reversal.id,
              reversal.tenantId,
              reversal.activityId,
              reversal.accountId,
              reversal.ledgerEntryId,
              reversal.kind,
              reversal.sourceRef,
              reversal.quantity.toString(),
              reversal.reason,
              reversal.actorRef,
              reversal.occurredAt,
              reversal.recordedAt,
            ],
          );
          inserted = stored.rows[0]!.inserted;
        } catch (error) {
          return mapAdjustmentError(error);
        }
        if (!inserted) {
          const racedReplay = await this.replayExisting(
            context.client,
            command,
            context.replayFrom,
          );
          if (racedReplay) return racedReplay;
          throw new LoyaltyAdjustmentError(
            'ADJUSTMENT_SOURCE_CONFLICT',
            'Loyalty adjustment source conflict.',
          );
        }
        await this.failureHook?.('after-reversal', context.client);

        const ledger = new PostgresLoyaltyLedgerTransaction(context.client);
        const posting = await ledger.postEntry(
          createLedgerEntry({
            id: reversal.ledgerEntryId,
            tenantId: reversal.tenantId,
            accountId: reversal.accountId,
            entryKind: 'DEBIT',
            quantity: -reversal.quantity,
            sourceKey: `adjustment:${reversal.id}`,
            occurredAt: reversal.occurredAt,
            recordedAt: reversal.recordedAt,
          }),
        );
        await this.failureHook?.('after-ledger', context.client);

        const result = createLoyaltyAdjustmentResult({
          reversal,
          unit: source.unit,
          balance: posting.balance,
        });
        const event: LoyaltyAdjustedEventV1 = {
          eventId: this.uuid(),
          type: 'loyalty.adjusted',
          schemaVersion: 1,
          tenantId: command.tenantId,
          aggregateType: 'activity-reversal',
          aggregateId: reversal.id,
          aggregateVersion: '1',
          occurredAt: reversal.occurredAt.toISOString(),
          recordedAt: reversal.recordedAt.toISOString(),
          correlationId: command.requestId,
          causationId: null,
          actorRef: command.actorRef,
          payload: {
            adjustmentId: reversal.id,
            activityId: reversal.activityId,
            accountId: reversal.accountId,
            ledgerEntryId: reversal.ledgerEntryId,
            kind: reversal.kind,
            unit: source.unit,
            quantity: reversal.quantity.toString(),
            balance: result.balance,
            available: result.available,
            debt: result.debt,
          },
        };
        await context.publish(event, []);
        await processReversalChallengesIfAvailable(context.client, {
          tenantId: command.tenantId,
          reversalId: reversal.id,
          actorRef: command.actorRef,
          requestId: command.requestId,
        });
        await processReversalStreaksIfAvailable(context.client, {
          tenantId: command.tenantId,
          reversalId: reversal.id,
          actorRef: command.actorRef,
          requestId: command.requestId,
        });
        await reevaluateMembershipTierIfAvailable(context.client, {
          tenantId: command.tenantId,
          membershipId: source.membership_id,
          asOf: reversal.recordedAt,
          actorRef: command.actorRef,
          requestId: command.requestId,
        });
        await this.failureHook?.('after-outbox', context.client);
        return result;
      },
    });
    return execution;
  }
}
