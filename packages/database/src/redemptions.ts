import { randomUUID } from 'node:crypto';
import type {
  RedemptionCancelledEventV1,
  RedemptionFulfilledEventV1,
  RedemptionReservedEventV1,
} from '@fideleo/contracts';
import {
  RedemptionError,
  type CancelRedemptionCommand,
  type CounterRedemptionCommand,
  type CounterRedemptionGateway,
  type CustomerRedemption,
  type FulfillRedemptionCommand,
  type RedemptionErrorCode,
  type RedemptionExpirationProcessor,
  type RedemptionGateway,
  type RedemptionPage,
  type ReserveRewardCommand,
  type RewardConditions,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresAsyncCommandExecutor } from './async-reliability';
import {
  withCustomerTenantTransaction,
  withCustomerTransaction,
  withTenantTransaction,
} from './tenant-context';
import { loadCardPosition } from './wallet-card-sync';

interface RedemptionRow {
  redemption_id: string;
  tenant_id: string;
  membership_id: string;
  account_id: string;
  reward_id: string;
  reward_version_id: string;
  stock_id: string;
  store_id: string;
  grant_id: string | null;
  hold_id: string | null;
  intent_key: string;
  unit: 'POINTS' | 'VISITS';
  cost_units: string;
  redemption_status: 'RESERVED' | 'CANCELLED' | 'EXPIRED' | 'FULFILLED';
  reserved_at: Date;
  expires_at: Date;
  cancelled_at: Date | null;
  expired_at: Date | null;
  fulfilled_at: Date | null;
  fulfillment_nonce: string | null;
  revision: string;
  reward_name: string;
  reward_version: number;
  description: string;
  conditions: RewardConditions;
  store_name: string;
}

interface IntentRow {
  redemption_id: string;
  reward_version_id: string;
  store_id: string;
  grant_id: string | null;
  idempotency_record_id: string;
}

interface RedemptionJson {
  redemptionId: string;
}

interface SettlementRow {
  settled: number;
  remaining: boolean;
}

interface CancellationRow {
  redemption_id: string;
  redemption_status: 'CANCELLED' | 'EXPIRED';
  expiration_command_id: string | null;
}

interface FulfillmentRow {
  redemption_id: string;
  redemption_status: 'FULFILLED' | 'EXPIRED';
  expiration_command_id: string | null;
}

function postgresCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapError(error: unknown): never {
  const mappings: Record<string, [RedemptionErrorCode, string]> = {
    P3601: ['REDEMPTION_INVALID', 'Redemption input is invalid.'],
    P3602: ['REDEMPTION_NOT_FOUND', 'Redemption was not found.'],
    P3603: ['REDEMPTION_VERSION_UNAVAILABLE', 'Reward version is unavailable.'],
    P3604: ['REDEMPTION_GRANT_INVALID', 'Reward grant is not usable.'],
    P3605: ['REDEMPTION_INSUFFICIENT_UNITS', 'Loyalty units are insufficient.'],
    P3606: ['REDEMPTION_INSUFFICIENT_STOCK', 'Reward stock is insufficient.'],
    P3607: ['REDEMPTION_INTENT_CONFLICT', 'Redemption intent has different content.'],
    P3608: ['REDEMPTION_NOT_RESERVED', 'Redemption is no longer reserved.'],
    P3609: ['REDEMPTION_GRANT_CONFLICT', 'Reward grant already has an active reservation.'],
    P3610: ['REDEMPTION_INVALID', 'Redemption projections are inconsistent.'],
    P3611: ['REDEMPTION_INVALID', 'A Redemption hold cannot be released independently.'],
    P3612: [
      'REDEMPTION_INSUFFICIENT_STOCK',
      'Expired stock commitments are still being settled. Retry the same intent.',
    ],
    P3701: ['REDEMPTION_INVALID', 'Redemption fulfillment input is invalid.'],
    P3702: ['REDEMPTION_FULFILLMENT_NOT_FOUND', 'Redemption fulfillment was not found.'],
    P3703: ['REDEMPTION_FULFILLMENT_NOT_RESERVED', 'Redemption is no longer reserved.'],
    P3704: ['REDEMPTION_INVALID', 'Redemption fulfillment projections are inconsistent.'],
    P3507: ['REDEMPTION_GRANT_INVALID', 'Reward grant is not usable.'],
    P3303: ['REDEMPTION_INSUFFICIENT_UNITS', 'Loyalty units are insufficient.'],
    P3304: ['REDEMPTION_DEBT_OUTSTANDING', 'Loyalty debt is outstanding.'],
    P3801: ['REDEMPTION_INVALID', 'Counter redemption input is invalid.'],
    P3802: [
      'REDEMPTION_COUNTER_READING_INVALID',
      'The wallet card reading is expired, already used or out of scope.',
    ],
    P3803: [
      'REDEMPTION_COUNTER_CODE_LOCKED',
      'Too many wrong withdrawal codes. Retry in 15 minutes.',
    ],
  };
  const mapped = mappings[postgresCode(error) ?? ''];
  if (mapped) throw new RedemptionError(mapped[0], mapped[1]);
  throw error;
}

function toRedemption(row: RedemptionRow): CustomerRedemption {
  return {
    id: row.redemption_id,
    tenantId: row.tenant_id,
    membershipId: row.membership_id,
    accountId: row.account_id,
    rewardId: row.reward_id,
    rewardVersionId: row.reward_version_id,
    stockId: row.stock_id,
    storeId: row.store_id,
    grantId: row.grant_id,
    holdId: row.hold_id,
    intentKey: row.intent_key,
    unit: row.unit,
    costUnits: BigInt(row.cost_units),
    status: row.redemption_status,
    reservedAt: row.reserved_at,
    expiresAt: row.expires_at,
    cancelledAt: row.cancelled_at,
    expiredAt: row.expired_at,
    fulfilledAt: row.fulfilled_at,
    fulfillmentNonce: row.fulfillment_nonce,
    revision: BigInt(row.revision),
    rewardName: row.reward_name,
    rewardVersion: row.reward_version,
    description: row.description,
    conditions: row.conditions,
    storeName: row.store_name,
  };
}

function toCurrentRedemption(row: RedemptionRow, now = new Date()): CustomerRedemption {
  const item = toRedemption(row);
  if (item.status === 'RESERVED' && now >= item.expiresAt) {
    item.status = 'EXPIRED';
    item.expiredAt = item.expiresAt;
    item.fulfillmentNonce = null;
  }
  return item;
}

export type RedemptionFailurePoint =
  | 'after-hold-stock-redemption'
  | 'after-outbox'
  | 'after-fulfillment'
  | 'after-fulfillment-outbox';

/** Code de retrait faux : la transaction est annulée, l'échec est compté à part. */
class WithdrawalCodeRejected extends Error {}

interface PreparedCounterRow {
  outcome: 'OK' | 'CODE_INVALID';
  membership_id: string;
  customer_id: string;
}

export class PostgresRedemptionGateway implements RedemptionGateway, CounterRedemptionGateway {
  private readonly executor: PostgresAsyncCommandExecutor;
  constructor(
    private readonly pool: Pool,
    private readonly uuid: () => string = randomUUID,
    private readonly failureHook?: (
      point: RedemptionFailurePoint,
      client: PoolClient,
    ) => Promise<void>,
  ) {
    this.executor = new PostgresAsyncCommandExecutor(pool, () => new Date(), uuid);
  }

  private async tenant(customerId: string, membershipId: string): Promise<string> {
    const tenantId = await withCustomerTransaction(this.pool, customerId, async (client) => {
      const result = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM membership
          WHERE id=$1 AND customer_id=$2 AND status='ACTIVE'`,
        [membershipId, customerId],
      );
      return result.rows[0]?.tenant_id ?? null;
    });
    if (!tenantId) throw new RedemptionError('REDEMPTION_NOT_FOUND', 'Membership was not found.');
    return tenantId;
  }

  private async snapshot(client: PoolClient, tenantId: string, id: string) {
    const result = await client.query<RedemptionRow>(
      'SELECT * FROM fideleo_redemption_snapshot_v2($1,$2)',
      [tenantId, id],
    );
    if (!result.rows[0])
      throw new RedemptionError('REDEMPTION_NOT_FOUND', 'Redemption was not found.');
    return toRedemption(result.rows[0]);
  }

  private async settleDueStock(
    tenantId: string,
    command: Pick<
      ReserveRewardCommand,
      'customerId' | 'membershipId' | 'rewardVersionId' | 'storeId'
    >,
  ): Promise<void> {
    for (let batch = 0; batch < 4; batch += 1) {
      const result = await withTenantTransaction(this.pool, tenantId, (client) =>
        client.query<SettlementRow>(
          'SELECT * FROM fideleo_settle_reward_stock_expirations($1,$2,$3,$4,$5,$6)',
          [
            tenantId,
            command.customerId,
            command.membershipId,
            command.rewardVersionId,
            command.storeId,
            25,
          ],
        ),
      );
      if (!result.rows[0]?.remaining) return;
    }
    throw new RedemptionError(
      'REDEMPTION_INSUFFICIENT_STOCK',
      'Expired stock commitments are still being settled. Retry the same intent.',
    );
  }

  async reserve(command: ReserveRewardCommand) {
    const tenantId = await this.tenant(command.customerId, command.membershipId);
    const id = this.uuid();
    const holdId = this.uuid();
    let execution;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.settleDueStock(tenantId, command);
        execution = await this.executor.execute<RedemptionJson>({
          tenantId,
          commandName: 'redemption.reserve.v1',
          idempotencyKey: `${command.customerId}:${command.membershipId}:${command.idempotencyKey}`,
          validatedRequest: {
            membershipId: command.membershipId,
            rewardVersionId: command.rewardVersionId,
            storeId: command.storeId,
            grantId: command.grantId,
            intentKey: command.intentKey,
          },
          execute: async (context) => {
            await context.client.query(
              `SELECT pg_advisory_xact_lock(hashtextextended(
              jsonb_build_array($1::text,$2::text,$3::text)::text,0))`,
              [tenantId, command.membershipId, command.intentKey],
            );
            const found = await context.client.query<IntentRow>(
              'SELECT * FROM fideleo_find_redemption_by_intent($1,$2,$3)',
              [tenantId, command.membershipId, command.intentKey],
            );
            const existing = found.rows[0];
            if (existing) {
              if (
                existing.reward_version_id !== command.rewardVersionId ||
                existing.store_id !== command.storeId ||
                existing.grant_id !== command.grantId
              ) {
                throw new RedemptionError(
                  'REDEMPTION_INTENT_CONFLICT',
                  'The durable Redemption intent already has different content.',
                );
              }
              return (await context.replayFrom(
                existing.idempotency_record_id,
                existing.redemption_id,
              )) as unknown as RedemptionJson;
            }
            const inserted = await context.client.query<{
              id: string;
              reserved_at: Date;
              expires_at: Date;
            }>(
              'SELECT id,reserved_at,expires_at FROM fideleo_insert_redemption($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
              [
                id,
                tenantId,
                command.customerId,
                command.membershipId,
                command.rewardVersionId,
                command.storeId,
                command.grantId,
                holdId,
                command.intentKey,
                command.actorRef,
                command.requestId,
              ],
            );
            const created = inserted.rows[0]!;
            await this.failureHook?.('after-hold-stock-redemption', context.client);
            const snapshot = await this.snapshot(context.client, tenantId, id);
            const event: RedemptionReservedEventV1 = {
              eventId: this.uuid(),
              type: 'redemption.reserved',
              schemaVersion: 1,
              tenantId,
              aggregateType: 'redemption',
              aggregateId: id,
              aggregateVersion: '1',
              occurredAt: created.reserved_at.toISOString(),
              recordedAt: created.reserved_at.toISOString(),
              correlationId: command.requestId,
              causationId: null,
              actorRef: command.actorRef,
              payload: {
                redemptionId: id,
                membershipId: command.membershipId,
                rewardVersionId: command.rewardVersionId,
                storeId: command.storeId,
                grantId: command.grantId,
                unit: snapshot.unit,
                costUnits: snapshot.costUnits.toString(),
                reservedAt: created.reserved_at.toISOString(),
                expiresAt: created.expires_at.toISOString(),
                status: 'RESERVED',
              },
            };
            await context.publish(event, []);
            await this.failureHook?.('after-outbox', context.client);
            return { redemptionId: id };
          },
        });
        break;
      } catch (error) {
        if (postgresCode(error) === 'P3612' && attempt < 2) continue;
        return mapError(error);
      }
    }
    if (!execution) throw new Error('Redemption reservation did not execute.');
    return {
      replayed: execution.replayed,
      result: await this.getCustomer(
        command.customerId,
        command.membershipId,
        execution.result.redemptionId,
      ),
    };
  }

  async cancel(command: CancelRedemptionCommand) {
    const tenantId = await this.tenant(command.customerId, command.membershipId);
    let execution;
    try {
      execution = await this.executor.execute<RedemptionJson>({
        tenantId,
        commandName: 'redemption.cancel.v1',
        idempotencyKey: `${command.customerId}:${command.membershipId}:${command.idempotencyKey}`,
        validatedRequest: {
          membershipId: command.membershipId,
          redemptionId: command.redemptionId,
        },
        execute: async (context) => {
          const changed = await context.client.query<CancellationRow>(
            'SELECT * FROM fideleo_cancel_redemption_v2($1,$2,$3,$4,$5,$6)',
            [
              tenantId,
              command.customerId,
              command.membershipId,
              command.redemptionId,
              command.actorRef,
              command.requestId,
            ],
          );
          const transition = changed.rows[0]!;
          if (transition.redemption_status === 'EXPIRED') {
            if (!transition.expiration_command_id) {
              throw new RedemptionError('REDEMPTION_INVALID', 'The expiration command is missing.');
            }
            return (await context.replayFrom(
              transition.expiration_command_id,
              transition.redemption_id,
            )) as unknown as RedemptionJson;
          }
          const snapshot = await this.snapshot(context.client, tenantId, command.redemptionId);
          const event: RedemptionCancelledEventV1 = {
            eventId: this.uuid(),
            type: 'redemption.cancelled',
            schemaVersion: 1,
            tenantId,
            aggregateType: 'redemption',
            aggregateId: snapshot.id,
            aggregateVersion: '2',
            occurredAt: snapshot.cancelledAt!.toISOString(),
            recordedAt: snapshot.cancelledAt!.toISOString(),
            correlationId: command.requestId,
            causationId: null,
            actorRef: command.actorRef,
            payload: {
              redemptionId: snapshot.id,
              membershipId: snapshot.membershipId,
              rewardVersionId: snapshot.rewardVersionId,
              storeId: snapshot.storeId,
              grantId: snapshot.grantId,
              unit: snapshot.unit,
              costUnits: snapshot.costUnits.toString(),
              reservedAt: snapshot.reservedAt.toISOString(),
              expiresAt: snapshot.expiresAt.toISOString(),
              status: 'CANCELLED',
            },
          };
          await context.publish(event, []);
          return { redemptionId: snapshot.id };
        },
      });
    } catch (error) {
      return mapError(error);
    }
    return {
      replayed: execution.replayed,
      result: await this.getCustomer(
        command.customerId,
        command.membershipId,
        execution.result.redemptionId,
      ),
    };
  }

  async fulfill(command: FulfillRedemptionCommand) {
    let execution;
    try {
      execution = await this.executor.execute<RedemptionJson>({
        tenantId: command.tenantId,
        commandName: 'redemption.fulfill.v1',
        idempotencyKey: `${command.staffMembershipId}:${command.storeId}:${command.idempotencyKey}`,
        validatedRequest: { storeId: command.storeId, nonce: command.nonce },
        execute: async (context) => {
          const changed = await context.client.query<FulfillmentRow>(
            'SELECT * FROM fideleo_fulfill_redemption($1,$2,$3,$4,$5,$6,$7)',
            [
              command.tenantId,
              command.storeId,
              command.staffMembershipId,
              command.nonce,
              command.actorRef,
              command.requestId,
              this.uuid(),
            ],
          );
          const transition = changed.rows[0]!;
          if (transition.redemption_status === 'EXPIRED') {
            if (!transition.expiration_command_id) {
              throw new RedemptionError('REDEMPTION_INVALID', 'The expiration command is missing.');
            }
            return (await context.replayFrom(
              transition.expiration_command_id,
              transition.redemption_id,
            )) as unknown as RedemptionJson;
          }
          const snapshot = await this.snapshot(
            context.client,
            command.tenantId,
            transition.redemption_id,
          );
          await this.failureHook?.('after-fulfillment', context.client);
          const event: RedemptionFulfilledEventV1 = {
            eventId: this.uuid(),
            type: 'redemption.fulfilled',
            schemaVersion: 1,
            tenantId: command.tenantId,
            aggregateType: 'redemption',
            aggregateId: snapshot.id,
            aggregateVersion: '2',
            occurredAt: snapshot.fulfilledAt!.toISOString(),
            recordedAt: snapshot.fulfilledAt!.toISOString(),
            correlationId: command.requestId,
            causationId: null,
            actorRef: command.actorRef,
            payload: {
              redemptionId: snapshot.id,
              membershipId: snapshot.membershipId,
              rewardVersionId: snapshot.rewardVersionId,
              storeId: snapshot.storeId,
              grantId: snapshot.grantId,
              unit: snapshot.unit,
              costUnits: snapshot.costUnits.toString(),
              reservedAt: snapshot.reservedAt.toISOString(),
              expiresAt: snapshot.expiresAt.toISOString(),
              fulfilledAt: snapshot.fulfilledAt!.toISOString(),
              status: 'FULFILLED',
            },
          };
          await context.publish(event, []);
          await this.failureHook?.('after-fulfillment-outbox', context.client);
          return { redemptionId: snapshot.id };
        },
      });
    } catch (error) {
      return mapError(error);
    }
    return {
      replayed: execution.replayed,
      result: await withTenantTransaction(this.pool, command.tenantId, (client) =>
        this.snapshot(client, command.tenantId, execution.result.redemptionId),
      ),
    };
  }

  /**
   * Retrait en caisse avec carte Wallet + code de retrait (FID-85, ADR-018 proposé). Réservation et
   * remise de la récompense affichée sur la carte, dans une seule commande idempotente.
   */
  async redeemAtCounter(command: CounterRedemptionCommand) {
    let execution;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        execution = await this.executor.execute<RedemptionJson>({
          tenantId: command.tenantId,
          commandName: 'redemption.counter.v1',
          idempotencyKey: `${command.staffMembershipId}:${command.storeId}:${command.idempotencyKey}`,
          // Le code de retrait n'est pas conservé dans l'empreinte de la commande.
          validatedRequest: { storeId: command.storeId, resolutionId: command.resolutionId },
          execute: (context) => this.counterRedemption(context, command),
        });
        break;
      } catch (error) {
        if (error instanceof WithdrawalCodeRejected) return this.rejectWithdrawalCode(command);
        if (postgresCode(error) === 'P3612' && attempt < 2) {
          await this.settleCounterStock(command);
          continue;
        }
        return mapError(error);
      }
    }
    if (!execution) throw new Error('Counter redemption did not execute.');
    return {
      replayed: execution.replayed,
      result: await withTenantTransaction(this.pool, command.tenantId, (client) =>
        this.snapshot(client, command.tenantId, execution.result.redemptionId),
      ),
    };
  }

  private async counterRedemption(
    context: Parameters<Parameters<PostgresAsyncCommandExecutor['execute']>[0]['execute']>[0],
    command: CounterRedemptionCommand,
  ): Promise<RedemptionJson> {
    const now = new Date();
    const prepared = await context.client.query<PreparedCounterRow>(
      'SELECT * FROM fideleo_withdrawal_prepare_redemption($1,$2,$3,$4,$5,$6)',
      [
        command.tenantId,
        command.storeId,
        command.staffMembershipId,
        command.resolutionId,
        command.withdrawalCode,
        now,
      ],
    );
    const target = prepared.rows[0]!;
    if (target.outcome !== 'OK') throw new WithdrawalCodeRejected();
    const position = await loadCardPosition(
      context.client,
      command.tenantId,
      target.membership_id,
      now,
    );
    const reward = position?.next;
    if (!position || !reward || reward.costUnits > position.available)
      throw new RedemptionError(
        'REDEMPTION_COUNTER_NO_REWARD',
        'No reward is available on this card.',
      );

    const id = this.uuid();
    const inserted = await context.client.query<{ reserved_at: Date; expires_at: Date }>(
      'SELECT reserved_at,expires_at FROM fideleo_insert_redemption($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [
        id,
        command.tenantId,
        target.customer_id,
        target.membership_id,
        reward.versionId,
        command.storeId,
        null,
        this.uuid(),
        this.uuid(),
        command.actorRef,
        command.requestId,
      ],
    );
    const created = inserted.rows[0]!;
    const reserved = await this.snapshot(context.client, command.tenantId, id);
    const base = {
      redemptionId: id,
      membershipId: target.membership_id,
      rewardVersionId: reserved.rewardVersionId,
      storeId: command.storeId,
      grantId: null,
      unit: reserved.unit,
      costUnits: reserved.costUnits.toString(),
      reservedAt: created.reserved_at.toISOString(),
      expiresAt: created.expires_at.toISOString(),
    };
    const reservedEvent: RedemptionReservedEventV1 = {
      eventId: this.uuid(),
      type: 'redemption.reserved',
      schemaVersion: 1,
      tenantId: command.tenantId,
      aggregateType: 'redemption',
      aggregateId: id,
      aggregateVersion: '1',
      occurredAt: created.reserved_at.toISOString(),
      recordedAt: created.reserved_at.toISOString(),
      correlationId: command.requestId,
      causationId: null,
      actorRef: command.actorRef,
      payload: { ...base, status: 'RESERVED' },
    };
    await context.publish(reservedEvent, []);

    const changed = await context.client.query<FulfillmentRow>(
      'SELECT * FROM fideleo_fulfill_redemption($1,$2,$3,$4,$5,$6,$7)',
      [
        command.tenantId,
        command.storeId,
        command.staffMembershipId,
        reserved.fulfillmentNonce,
        command.actorRef,
        command.requestId,
        this.uuid(),
      ],
    );
    if (changed.rows[0]?.redemption_status !== 'FULFILLED')
      throw new RedemptionError('REDEMPTION_INVALID', 'The counter redemption did not complete.');
    const fulfilled = await this.snapshot(context.client, command.tenantId, id);
    const fulfilledEvent: RedemptionFulfilledEventV1 = {
      eventId: this.uuid(),
      type: 'redemption.fulfilled',
      schemaVersion: 1,
      tenantId: command.tenantId,
      aggregateType: 'redemption',
      aggregateId: id,
      aggregateVersion: '2',
      occurredAt: fulfilled.fulfilledAt!.toISOString(),
      recordedAt: fulfilled.fulfilledAt!.toISOString(),
      correlationId: command.requestId,
      causationId: null,
      actorRef: command.actorRef,
      payload: {
        ...base,
        fulfilledAt: fulfilled.fulfilledAt!.toISOString(),
        status: 'FULFILLED',
      },
    };
    await context.publish(fulfilledEvent, []);
    return { redemptionId: id };
  }

  /** Compte le code faux hors de la transaction annulée ; le 5e échec bloque 15 minutes. */
  private async rejectWithdrawalCode(command: CounterRedemptionCommand): Promise<never> {
    let locked: boolean;
    try {
      const result = await withTenantTransaction(this.pool, command.tenantId, (client) =>
        client.query<{ locked_until: Date | null }>(
          'SELECT * FROM fideleo_record_withdrawal_code_failure($1,$2,$3,$4,$5)',
          [
            command.tenantId,
            command.storeId,
            command.staffMembershipId,
            command.resolutionId,
            new Date(),
          ],
        ),
      );
      const lockedUntil = result.rows[0]?.locked_until;
      locked = lockedUntil !== null && lockedUntil !== undefined && lockedUntil > new Date();
    } catch (error) {
      return mapError(error);
    }
    if (locked)
      throw new RedemptionError(
        'REDEMPTION_COUNTER_CODE_LOCKED',
        'Too many wrong withdrawal codes. Retry in 15 minutes.',
      );
    throw new RedemptionError('REDEMPTION_COUNTER_CODE_INVALID', 'The withdrawal code is wrong.');
  }

  private async settleCounterStock(command: CounterRedemptionCommand): Promise<void> {
    const target = await withTenantTransaction(this.pool, command.tenantId, async (client) => {
      const found = await client.query<{ membership_id: string; customer_id: string }>(
        `SELECT resolution.membership_id, membership.customer_id
         FROM wallet_card_resolution resolution
         JOIN membership ON membership.tenant_id = resolution.tenant_id
           AND membership.id = resolution.membership_id
         WHERE resolution.tenant_id = $1 AND resolution.id = $2`,
        [command.tenantId, command.resolutionId],
      );
      const row = found.rows[0];
      if (!row) return null;
      const position = await loadCardPosition(
        client,
        command.tenantId,
        row.membership_id,
        new Date(),
      );
      return position?.next
        ? {
            customerId: row.customer_id,
            membershipId: row.membership_id,
            rewardVersionId: position.next.versionId,
          }
        : null;
    });
    if (target)
      await this.settleDueStock(command.tenantId, { ...target, storeId: command.storeId });
  }

  async getCustomer(customerId: string, membershipId: string, redemptionId: string) {
    const tenantId = await this.tenant(customerId, membershipId);
    return withCustomerTenantTransaction(this.pool, customerId, tenantId, async (client) => {
      const result = await client.query<RedemptionRow>(
        `SELECT snapshot.* FROM fideleo_redemption_snapshot_v2($1,$2) snapshot
          WHERE snapshot.membership_id=$3`,
        [tenantId, redemptionId, membershipId],
      );
      if (!result.rows[0])
        throw new RedemptionError('REDEMPTION_NOT_FOUND', 'Redemption was not found.');
      return toCurrentRedemption(result.rows[0]);
    });
  }

  async listCustomer(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: { reservedAt: Date; id: string } | null },
  ): Promise<RedemptionPage> {
    const tenantId = await this.tenant(customerId, membershipId);
    return withCustomerTenantTransaction(this.pool, customerId, tenantId, async (client) => {
      const result = await client.query<RedemptionRow>(
        'SELECT * FROM fideleo_list_customer_redemptions_v2($1,$2,$3,$4,$5)',
        [
          customerId,
          membershipId,
          page.limit + 1,
          page.cursor?.reservedAt ?? null,
          page.cursor?.id ?? null,
        ],
      );
      const observedAt = new Date();
      const visible = result.rows
        .slice(0, page.limit)
        .map((row) => toCurrentRedemption(row, observedAt));
      const last = visible.at(-1);
      return {
        items: visible,
        nextCursor:
          result.rows.length > page.limit && last
            ? Buffer.from(
                JSON.stringify({ reservedAt: last.reservedAt.toISOString(), id: last.id }),
              ).toString('base64url')
            : null,
      };
    });
  }
}

export class PostgresRedemptionExpirationProcessor implements RedemptionExpirationProcessor {
  constructor(private readonly pool: Pool) {}
  async processDue(limit: number) {
    const result = await this.pool.query<{ claimed: number; expired: number }>(
      'SELECT * FROM fideleo_process_redemption_expirations($1)',
      [limit],
    );
    return result.rows[0] ?? { claimed: 0, expired: 0 };
  }
}
