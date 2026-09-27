import { randomUUID } from 'node:crypto';
import type { RewardGrantedEventV1 } from '@fideleo/contracts';
import {
  createRewardGrant,
  RewardGrantError,
  type CustomerRewardGrant,
  type GrantRewardCommand,
  type RewardConditions,
  type RewardGrant,
  type RewardGrantErrorCode,
  type RewardGrantGateway,
  type RewardGrantPage,
  type RewardGrantStatus,
  type RewardGrantValidity,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresAsyncCommandExecutor } from './async-reliability';
import { withCustomerTenantTransaction, withCustomerTransaction } from './tenant-context';

interface GrantRow {
  id: string;
  tenant_id: string;
  membership_id: string;
  reward_version_id: string;
  source_type: string;
  source_ref: string;
  granted_at: Date;
  expires_at: Date | null;
  status: RewardGrantStatus;
  created_at: Date;
  idempotency_record_id: string;
}

interface CustomerGrantRow {
  grant_id: string;
  tenant_id: string;
  membership_id: string;
  reward_version_id: string;
  granted_at: Date;
  expires_at: Date | null;
  grant_status: RewardGrantStatus;
  created_at: Date;
  reward_id: string;
  reward_name: string;
  reward_version: number;
  description: string;
  unit: 'POINTS' | 'VISITS';
  cost_units: string;
  conditions: RewardConditions;
  validity: RewardGrantValidity;
  revoked: boolean;
  consumed: boolean;
}

interface GrantJson {
  id: string;
  tenantId: string;
  membershipId: string;
  rewardVersionId: string;
  sourceType: string;
  sourceRef: string;
  grantedAt: string;
  expiresAt: string | null;
  status: RewardGrantStatus;
  createdAt: string;
}

export type RewardGrantFailurePoint = 'after-grant' | 'after-outbox';

function postgresCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapGrantError(error: unknown): never {
  const mappings: Record<string, [RewardGrantErrorCode, string]> = {
    P3501: ['REWARD_GRANT_INVALID', 'Reward grant input is invalid.'],
    P3502: [
      'REWARD_GRANT_MEMBERSHIP_NOT_ELIGIBLE',
      'Membership is not eligible for a reward grant.',
    ],
    P3503: ['REWARD_GRANT_SOURCE_CONFLICT', 'Reward grant source has different content.'],
    P3504: ['REWARD_GRANT_VERSION_NOT_AVAILABLE', 'Published reward version is not available.'],
    P3505: ['REWARD_GRANT_NOT_FOUND', 'Reward grant Membership was not found.'],
    P3506: ['REWARD_GRANT_INVALID', 'Reward grant history is immutable.'],
    P3507: ['REWARD_GRANT_NOT_USABLE', 'Reward grant is not usable.'],
  };
  const mapped = mappings[postgresCode(error) ?? ''];
  if (mapped) throw new RewardGrantError(mapped[0], mapped[1]);
  throw error;
}

function toGrant(row: GrantRow): RewardGrant {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    membershipId: row.membership_id,
    rewardVersionId: row.reward_version_id,
    sourceType: row.source_type,
    sourceRef: row.source_ref,
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
    status: row.status,
    createdAt: row.created_at,
  };
}

function toJson(grant: RewardGrant): GrantJson {
  return {
    ...grant,
    grantedAt: grant.grantedAt.toISOString(),
    expiresAt: grant.expiresAt?.toISOString() ?? null,
    createdAt: grant.createdAt.toISOString(),
  };
}

function fromJson(grant: GrantJson): RewardGrant {
  return {
    ...grant,
    grantedAt: new Date(grant.grantedAt),
    expiresAt: grant.expiresAt ? new Date(grant.expiresAt) : null,
    createdAt: new Date(grant.createdAt),
  };
}

function sameBusinessContent(existing: RewardGrant, command: GrantRewardCommand): boolean {
  return (
    existing.membershipId === command.membershipId &&
    existing.rewardVersionId === command.rewardVersionId &&
    existing.sourceType === command.sourceType &&
    existing.sourceRef === command.sourceRef &&
    existing.grantedAt.getTime() === command.grantedAt.getTime() &&
    (existing.expiresAt?.getTime() ?? null) === (command.expiresAt?.getTime() ?? null)
  );
}

export class PostgresRewardGrantGateway implements RewardGrantGateway {
  private readonly executor: PostgresAsyncCommandExecutor;

  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
    private readonly failureHook?: (
      point: RewardGrantFailurePoint,
      client: PoolClient,
    ) => Promise<void>,
  ) {
    this.executor = new PostgresAsyncCommandExecutor(pool, now, uuid);
  }

  private async findBySource(
    client: PoolClient,
    command: GrantRewardCommand,
  ): Promise<GrantRow | null> {
    const result = await client.query<GrantRow>(
      'SELECT * FROM fideleo_find_reward_grant_by_source($1,$2,$3,$4)',
      [command.tenantId, command.membershipId, command.sourceType, command.sourceRef],
    );
    return result.rows[0] ?? null;
  }

  async grant(command: GrantRewardCommand): Promise<{ replayed: boolean; result: RewardGrant }> {
    const candidateId = this.uuid();
    const execution = await this.executor.execute<GrantJson>({
      tenantId: command.tenantId,
      commandName: 'reward.grant.v1',
      idempotencyKey: `${command.actorRef}:${command.idempotencyKey}`,
      validatedRequest: {
        membershipId: command.membershipId,
        rewardVersionId: command.rewardVersionId,
        sourceType: command.sourceType,
        sourceRef: command.sourceRef,
        grantedAt: command.grantedAt.toISOString(),
        expiresAt: command.expiresAt?.toISOString() ?? null,
      },
      execute: async (context) => {
        await context.client.query(
          `SELECT pg_advisory_xact_lock(
             hashtextextended(jsonb_build_array($1::text,$2::text,$3::text,$4::text)::text, 0)
           )`,
          [command.tenantId, command.membershipId, command.sourceType, command.sourceRef],
        );
        const existingRow = await this.findBySource(context.client, command);
        if (existingRow) {
          const existing = toGrant(existingRow);
          if (!sameBusinessContent(existing, command)) {
            throw new RewardGrantError(
              'REWARD_GRANT_SOURCE_CONFLICT',
              'The durable reward grant source already has different business content.',
            );
          }
          return (await context.replayFrom(
            existingRow.idempotency_record_id,
            existing.id,
          )) as unknown as GrantJson;
        }

        const createdAt = this.now();
        const grant = createRewardGrant({
          id: candidateId,
          tenantId: command.tenantId,
          membershipId: command.membershipId,
          rewardVersionId: command.rewardVersionId,
          sourceType: command.sourceType,
          sourceRef: command.sourceRef,
          grantedAt: command.grantedAt,
          expiresAt: command.expiresAt,
          createdAt,
        });
        await context.client
          .query('SELECT fideleo_insert_reward_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
            grant.id,
            grant.tenantId,
            grant.membershipId,
            grant.rewardVersionId,
            grant.sourceType,
            grant.sourceRef,
            grant.grantedAt,
            grant.expiresAt,
            command.actorRef,
            command.requestId,
            grant.createdAt,
          ])
          .catch(mapGrantError);
        await this.failureHook?.('after-grant', context.client);

        const event: RewardGrantedEventV1 = {
          eventId: this.uuid(),
          type: 'reward.granted',
          schemaVersion: 1,
          tenantId: grant.tenantId,
          aggregateType: 'reward-grant',
          aggregateId: grant.id,
          aggregateVersion: '1',
          occurredAt: grant.createdAt.toISOString(),
          recordedAt: grant.createdAt.toISOString(),
          correlationId: command.requestId,
          causationId: null,
          actorRef: command.actorRef,
          payload: {
            grantId: grant.id,
            membershipId: grant.membershipId,
            rewardVersionId: grant.rewardVersionId,
            grantedAt: grant.grantedAt.toISOString(),
            expiresAt: grant.expiresAt?.toISOString() ?? null,
          },
        };
        await context.publish(event, []);
        await this.failureHook?.('after-outbox', context.client);
        return toJson(grant);
      },
    });
    return { replayed: execution.replayed, result: fromJson(execution.result) };
  }

  async listCustomer(
    customerId: string,
    membershipId: string,
    page: {
      limit: number;
      cursor: { grantedAt: Date; id: string } | null;
      now: Date;
    },
  ): Promise<RewardGrantPage> {
    const tenantId = await withCustomerTransaction(this.pool, customerId, async (client) => {
      const result = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM membership
          WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE'`,
        [membershipId, customerId],
      );
      return result.rows[0]?.tenant_id ?? null;
    });
    if (!tenantId)
      throw new RewardGrantError('REWARD_GRANT_NOT_FOUND', 'Membership was not found.');

    return withCustomerTenantTransaction(this.pool, customerId, tenantId, async (client) => {
      let result;
      try {
        result = await client.query<CustomerGrantRow>(
          'SELECT * FROM fideleo_list_customer_reward_grants_v3($1,$2,$3,$4,$5)',
          [
            membershipId,
            page.limit + 1,
            page.cursor?.grantedAt ?? null,
            page.cursor?.id ?? null,
            page.now,
          ],
        );
      } catch (error) {
        return mapGrantError(error);
      }
      const visible = result.rows.slice(0, page.limit);
      const items: CustomerRewardGrant[] = visible.map((row) => ({
        grant: {
          id: row.grant_id,
          tenantId: row.tenant_id,
          membershipId: row.membership_id,
          rewardVersionId: row.reward_version_id,
          grantedAt: row.granted_at,
          expiresAt: row.expires_at,
          status: row.grant_status,
          createdAt: row.created_at,
        },
        rewardId: row.reward_id,
        rewardName: row.reward_name,
        rewardVersion: row.reward_version,
        description: row.description,
        unit: row.unit,
        costUnits: BigInt(row.cost_units),
        conditions: row.conditions,
        validity: row.validity,
        revoked: row.revoked,
        consumed: row.consumed,
      }));
      const last = visible.at(-1);
      return {
        items,
        nextCursor:
          result.rows.length > page.limit && last
            ? Buffer.from(
                JSON.stringify({ grantedAt: last.granted_at.toISOString(), id: last.grant_id }),
              ).toString('base64url')
            : null,
      };
    });
  }
}
