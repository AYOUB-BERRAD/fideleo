import { randomUUID } from 'node:crypto';
import type {
  ArchiveRewardCommand,
  CreateOnboardingRewardCommand,
  CreateRewardCommand,
  CreateRewardDraftCommand,
  CustomerRewardCatalogItem,
  PublishRewardDraftCommand,
  RewardCatalogGateway,
  RewardCatalogOptions,
  RewardConditions,
  RewardCursor,
  RewardErrorCode,
  RewardPage,
  RewardSnapshot,
  RewardStockMode,
  RewardStoreStock,
  RewardVersion,
  UpdateRewardDraftCommand,
  UpdateRewardStockCommand,
} from '@fideleo/domain';
import { RewardError, rewardStockAvailable } from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresAsyncCommandExecutor, type JsonValue } from './async-reliability';
import {
  withCustomerTenantTransaction,
  withCustomerTransaction,
  withTenantTransaction,
} from './tenant-context';

interface RewardRow {
  id: string;
  tenant_id: string;
  program_id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  revision: string;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

interface VersionRow {
  id: string;
  tenant_id: string;
  reward_id: string;
  version: number;
  unit: 'POINTS' | 'VISITS';
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  description: string;
  cost_units: string;
  conditions: RewardConditions;
  revision: string;
  valid_from: Date;
  valid_to: Date | null;
  created_at: Date;
  updated_at: Date;
  published_at: Date | null;
  retired_at: Date | null;
}

interface StockRow {
  id: string;
  tenant_id: string;
  reward_id: string;
  store_id: string;
  store_name?: string;
  mode: RewardStockMode;
  remaining_quantity: string | null;
  reserved_quantity: string;
  revision: string;
  created_at: Date;
  updated_at: Date;
}

interface CustomerCatalogRow extends RewardRow {
  version_id: string;
  version: number;
  unit: 'POINTS' | 'VISITS';
  description: string;
  cost_units: string;
  conditions: RewardConditions;
}

interface SnapshotJson {
  reward: {
    id: string;
    tenantId: string;
    programId: string;
    name: string;
    status: 'ACTIVE' | 'ARCHIVED';
    revision: string;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
  };
  versions: Array<{
    id: string;
    tenantId: string;
    rewardId: string;
    version: number;
    unit: 'POINTS' | 'VISITS';
    status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
    description: string;
    costUnits: string;
    conditions: RewardConditions;
    revision: string;
    validFrom: string;
    validTo: string | null;
    createdAt: string;
    updatedAt: string;
    publishedAt: string | null;
    retiredAt: string | null;
  }>;
  stocks: Array<{
    id: string;
    tenantId: string;
    rewardId: string;
    storeId: string;
    mode: RewardStockMode;
    remainingQuantity: string | null;
    reservedQuantity: string;
    revision: string;
    createdAt: string;
    updatedAt: string;
  }>;
}

const rewardColumns = `id, tenant_id, program_id, name, status, revision,
  created_at, updated_at, archived_at`;
const versionColumns = `id, tenant_id, reward_id, version, unit, status, description,
  cost_units, conditions, revision, valid_from, valid_to, created_at, updated_at,
  published_at, retired_at`;
const stockColumns = `id, tenant_id, reward_id, store_id, mode, remaining_quantity,
  reserved_quantity, revision, created_at, updated_at`;

function toSnapshotJson(snapshot: RewardSnapshot): SnapshotJson {
  return {
    reward: {
      ...snapshot.reward,
      revision: snapshot.reward.revision.toString(),
      createdAt: snapshot.reward.createdAt.toISOString(),
      updatedAt: snapshot.reward.updatedAt.toISOString(),
      archivedAt: snapshot.reward.archivedAt?.toISOString() ?? null,
    },
    versions: snapshot.versions.map((version) => ({
      ...version,
      costUnits: version.costUnits.toString(),
      revision: version.revision.toString(),
      validFrom: version.validFrom.toISOString(),
      validTo: version.validTo?.toISOString() ?? null,
      createdAt: version.createdAt.toISOString(),
      updatedAt: version.updatedAt.toISOString(),
      publishedAt: version.publishedAt?.toISOString() ?? null,
      retiredAt: version.retiredAt?.toISOString() ?? null,
    })),
    stocks: snapshot.stocks.map((stock) => ({
      ...stock,
      remainingQuantity: stock.remainingQuantity?.toString() ?? null,
      reservedQuantity: stock.reservedQuantity.toString(),
      revision: stock.revision.toString(),
      createdAt: stock.createdAt.toISOString(),
      updatedAt: stock.updatedAt.toISOString(),
    })),
  };
}

function fromSnapshotJson(snapshot: SnapshotJson): RewardSnapshot {
  return {
    reward: {
      ...snapshot.reward,
      revision: BigInt(snapshot.reward.revision),
      createdAt: new Date(snapshot.reward.createdAt),
      updatedAt: new Date(snapshot.reward.updatedAt),
      archivedAt: snapshot.reward.archivedAt ? new Date(snapshot.reward.archivedAt) : null,
    },
    versions: snapshot.versions.map((version) => ({
      ...version,
      costUnits: BigInt(version.costUnits),
      revision: BigInt(version.revision),
      validFrom: new Date(version.validFrom),
      validTo: version.validTo ? new Date(version.validTo) : null,
      createdAt: new Date(version.createdAt),
      updatedAt: new Date(version.updatedAt),
      publishedAt: version.publishedAt ? new Date(version.publishedAt) : null,
      retiredAt: version.retiredAt ? new Date(version.retiredAt) : null,
    })),
    stocks: snapshot.stocks.map((stock) => ({
      ...stock,
      remainingQuantity: stock.remainingQuantity === null ? null : BigInt(stock.remainingQuantity),
      reservedQuantity: BigInt(stock.reservedQuantity),
      revision: BigInt(stock.revision),
      createdAt: new Date(stock.createdAt),
      updatedAt: new Date(stock.updatedAt),
    })),
  };
}

function postgresCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapRewardError(error: unknown): never {
  const mappings: Record<string, [RewardErrorCode, string]> = {
    P3401: ['REWARD_INVALID', 'Reward input is invalid.'],
    P3402: ['REWARD_NOT_FOUND', 'Reward resource was not found.'],
    P3403: ['REWARD_VERSION_PRECONDITION_FAILED', 'Reward version precondition failed.'],
    P3404: ['REWARD_VERSION_NOT_DRAFT', 'Reward version is not a DRAFT.'],
    P3405: ['REWARD_PROGRAM_UNIT_MISMATCH', 'Reward unit differs from its program.'],
    P3406: ['REWARD_STOCK_BELOW_RESERVED', 'Reward stock is below its reserved quantity.'],
    P3407: ['REWARD_ARCHIVED', 'Reward is archived.'],
    P3408: ['REWARD_VERSION_PROTECTED', 'Reward history is protected.'],
    P3409: ['REWARD_STOCK_INVALID', 'Reward stock input is invalid.'],
    P7406: ['REWARD_INVALID', 'The reserved onboarding reward conflicts with existing data.'],
    P7408: ['ONBOARDING_PUBLICATION_IN_PROGRESS', 'Onboarding publication is in progress.'],
  };
  const mapped = mappings[postgresCode(error) ?? ''];
  if (mapped) throw new RewardError(mapped[0], mapped[1]);
  throw error;
}

function mapRewardStockError(error: unknown): never {
  if (postgresCode(error) === 'P3403') {
    throw new RewardError('REWARD_STOCK_VERSION_CONFLICT', 'Reward stock revision conflict.');
  }
  return mapRewardError(error);
}

function toVersion(row: VersionRow): RewardVersion {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    rewardId: row.reward_id,
    version: row.version,
    unit: row.unit,
    status: row.status,
    description: row.description,
    costUnits: BigInt(row.cost_units),
    conditions: row.conditions,
    revision: BigInt(row.revision),
    validFrom: row.valid_from,
    validTo: row.valid_to,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    retiredAt: row.retired_at,
  };
}

function toStock(row: StockRow): RewardStoreStock {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    rewardId: row.reward_id,
    storeId: row.store_id,
    mode: row.mode,
    remainingQuantity: row.remaining_quantity === null ? null : BigInt(row.remaining_quantity),
    reservedQuantity: BigInt(row.reserved_quantity),
    revision: BigInt(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function findSnapshot(client: PoolClient, rewardId: string): Promise<RewardSnapshot | null> {
  const rewardResult = await client.query<RewardRow>(
    `SELECT ${rewardColumns} FROM reward WHERE id = $1`,
    [rewardId],
  );
  const row = rewardResult.rows[0];
  if (!row) return null;
  const [versions, stocks] = await Promise.all([
    client.query<VersionRow>(
      `SELECT ${versionColumns} FROM reward_version WHERE reward_id = $1 ORDER BY version DESC`,
      [rewardId],
    ),
    client.query<StockRow>(
      `SELECT ${stockColumns} FROM reward_store_stock WHERE reward_id = $1 ORDER BY store_id`,
      [rewardId],
    ),
  ]);
  return {
    reward: {
      id: row.id,
      tenantId: row.tenant_id,
      programId: row.program_id,
      name: row.name,
      status: row.status,
      revision: BigInt(row.revision),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
    },
    versions: versions.rows.map(toVersion),
    stocks: stocks.rows.map(toStock),
  };
}

function requestId(value: string): string {
  return value;
}

export class PostgresRewardCatalogGateway implements RewardCatalogGateway {
  private readonly executor: PostgresAsyncCommandExecutor;

  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
  ) {
    this.executor = new PostgresAsyncCommandExecutor(pool, now, uuid);
  }

  private async mutate(
    command: {
      tenantId: string;
      rewardId?: string;
      idempotencyKey: string;
      actorRef: string;
      requestId: string;
    },
    name: string,
    request: JsonValue,
    action: 'CREATED' | 'DRAFT_CREATED' | 'DRAFT_UPDATED' | 'PUBLISHED' | 'ARCHIVED',
    operation: (client: PoolClient, rewardId: string, now: Date) => Promise<void>,
    idempotencyIdentity?: string,
  ): Promise<{ replayed: boolean; result: RewardSnapshot }> {
    const rewardId = command.rewardId ?? this.uuid();
    const execution = await this.executor.execute<SnapshotJson>({
      tenantId: command.tenantId,
      commandName: name,
      idempotencyKey: idempotencyIdentity ?? `${command.actorRef}:${command.idempotencyKey}`,
      validatedRequest: request,
      execute: async (context) => {
        const changedAt = this.now();
        await operation(context.client, rewardId, changedAt).catch(mapRewardError);
        const snapshot = await findSnapshot(context.client, rewardId);
        if (!snapshot) throw new RewardError('REWARD_NOT_FOUND', 'Reward was not found.');
        const version = snapshot.versions.find((candidate) =>
          action === 'PUBLISHED' ? candidate.status === 'PUBLISHED' : candidate.status === 'DRAFT',
        );
        await context.publish(
          {
            eventId: this.uuid(),
            type: 'reward.changed',
            schemaVersion: 1,
            tenantId: command.tenantId,
            aggregateType: 'reward',
            aggregateId: rewardId,
            aggregateVersion: snapshot.reward.revision.toString(),
            occurredAt: changedAt.toISOString(),
            recordedAt: changedAt.toISOString(),
            correlationId: command.requestId,
            causationId: null,
            actorRef: command.actorRef,
            payload: {
              action,
              rewardId,
              rewardVersionId: version?.id ?? null,
              rewardVersion: version?.version ?? null,
            },
          },
          [],
        );
        return toSnapshotJson(snapshot);
      },
    });
    return { replayed: execution.replayed, result: fromSnapshotJson(execution.result) };
  }

  private createWithIds(
    command: CreateRewardCommand & { rewardId?: string },
    versionId: string,
    idempotencyIdentity?: string,
  ) {
    return this.mutate(
      command,
      'reward.create.v1',
      {
        ...(command.rewardId ? { rewardId: command.rewardId, rewardVersionId: versionId } : {}),
        programId: command.programId,
        ...(command.programVersionId ? { programVersionId: command.programVersionId } : {}),
        name: command.name,
        unit: command.unit,
        description: command.description,
        costUnits: command.costUnits.toString(),
        conditions: command.conditions,
      },
      'CREATED',
      async (client, rewardId, now) => {
        const functionName = command.programVersionId
          ? 'fideleo_create_onboarding_reward'
          : 'fideleo_create_reward';
        const values = [
          command.tenantId,
          rewardId,
          versionId,
          command.programId,
          ...(command.programVersionId ? [command.programVersionId] : []),
          command.name,
          command.unit,
          command.description,
          command.costUnits.toString(),
          command.conditions,
          command.actorRef,
          requestId(command.requestId),
          now,
        ];
        const placeholders = values.map((_, index) => `$${index + 1}`).join(',');
        await client.query(`SELECT ${functionName}(${placeholders})`, values);
      },
      idempotencyIdentity,
    );
  }

  create(command: CreateRewardCommand) {
    return this.createWithIds(command, this.uuid());
  }

  createOnboarding(command: CreateOnboardingRewardCommand) {
    return this.createWithIds(
      command,
      command.rewardVersionId,
      `onboarding-reward:${command.tenantId}:${command.rewardId}`,
    );
  }

  createDraft(command: CreateRewardDraftCommand) {
    const versionId = this.uuid();
    return this.mutate(
      command,
      'reward.draft.create.v1',
      {
        rewardId: command.rewardId,
        unit: command.unit,
        description: command.description,
        costUnits: command.costUnits.toString(),
        conditions: command.conditions,
      },
      'DRAFT_CREATED',
      async (client, rewardId, now) => {
        await client.query('SELECT fideleo_create_reward_draft($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
          command.tenantId,
          rewardId,
          versionId,
          command.unit,
          command.description,
          command.costUnits.toString(),
          command.conditions,
          command.actorRef,
          requestId(command.requestId),
          now,
        ]);
      },
    );
  }

  updateDraft(command: UpdateRewardDraftCommand) {
    return this.mutate(
      command,
      'reward.draft.update.v1',
      {
        rewardId: command.rewardId,
        versionId: command.versionId,
        expectedRevision: command.expectedRevision.toString(),
        description: command.description ?? null,
        costUnits: command.costUnits?.toString() ?? null,
        conditions: command.conditions ?? null,
      },
      'DRAFT_UPDATED',
      async (client, rewardId, now) => {
        await client.query('SELECT fideleo_update_reward_draft($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
          command.tenantId,
          rewardId,
          command.versionId,
          command.expectedRevision.toString(),
          command.description ?? null,
          command.costUnits?.toString() ?? null,
          command.conditions ?? null,
          command.actorRef,
          requestId(command.requestId),
          now,
        ]);
      },
    );
  }

  publish(command: PublishRewardDraftCommand) {
    return this.mutate(
      command,
      'reward.publish.v1',
      {
        rewardId: command.rewardId,
        versionId: command.versionId,
        expectedPublishedVersion: command.expectedPublishedVersion,
      },
      'PUBLISHED',
      async (client, rewardId, now) => {
        await client.query('SELECT fideleo_publish_reward_draft($1,$2,$3,$4,$5,$6,$7)', [
          command.tenantId,
          rewardId,
          command.versionId,
          command.expectedPublishedVersion,
          command.actorRef,
          requestId(command.requestId),
          now,
        ]);
      },
    );
  }

  archive(command: ArchiveRewardCommand) {
    return this.mutate(
      command,
      'reward.archive.v1',
      {
        rewardId: command.rewardId,
        expectedRevision: command.expectedRevision.toString(),
      },
      'ARCHIVED',
      async (client, rewardId, now) => {
        await client.query('SELECT fideleo_archive_reward($1,$2,$3,$4,$5,$6)', [
          command.tenantId,
          rewardId,
          command.expectedRevision.toString(),
          command.actorRef,
          requestId(command.requestId),
          now,
        ]);
      },
    );
  }

  async updateStock(command: UpdateRewardStockCommand) {
    const stockId = this.uuid();
    const execution = await this.executor.execute<SnapshotJson>({
      tenantId: command.tenantId,
      commandName: 'reward.stock.update.v1',
      idempotencyKey: `${command.actorRef}:${command.idempotencyKey}`,
      validatedRequest: {
        rewardId: command.rewardId,
        storeId: command.storeId,
        expectedRevision: command.expectedRevision.toString(),
        mode: command.mode,
        remainingQuantity: command.remainingQuantity?.toString() ?? null,
        reason: command.reason,
      },
      execute: async (context) => {
        const now = this.now();
        await context.client
          .query('SELECT fideleo_update_reward_stock($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
            command.tenantId,
            stockId,
            command.rewardId,
            command.storeId,
            command.expectedRevision.toString(),
            command.mode,
            command.remainingQuantity?.toString() ?? null,
            command.actorRef,
            requestId(command.requestId),
            command.reason,
            now,
          ])
          .catch(mapRewardStockError);
        const snapshot = await findSnapshot(context.client, command.rewardId);
        if (!snapshot) throw new RewardError('REWARD_NOT_FOUND', 'Reward was not found.');
        const stock = snapshot.stocks.find((candidate) => candidate.storeId === command.storeId)!;
        await context.publish(
          {
            eventId: this.uuid(),
            type: 'reward.stock-updated',
            schemaVersion: 1,
            tenantId: command.tenantId,
            aggregateType: 'reward-stock',
            aggregateId: stock.id,
            aggregateVersion: stock.revision.toString(),
            occurredAt: now.toISOString(),
            recordedAt: now.toISOString(),
            correlationId: command.requestId,
            causationId: null,
            actorRef: command.actorRef,
            payload: {
              rewardId: command.rewardId,
              stockId: stock.id,
              storeId: stock.storeId,
              mode: stock.mode,
              remainingQuantity: stock.remainingQuantity?.toString() ?? null,
              reservedQuantity: stock.reservedQuantity.toString(),
              availableQuantity: rewardStockAvailable(stock)?.toString() ?? null,
            },
          },
          [],
        );
        return toSnapshotJson(snapshot);
      },
    });
    return { replayed: execution.replayed, result: fromSnapshotJson(execution.result) };
  }

  getBusiness(tenantId: string, rewardId: string) {
    return withTenantTransaction(this.pool, tenantId, (client) => findSnapshot(client, rewardId));
  }

  listBusiness(tenantId: string, page: { limit: number; cursor: RewardCursor | null }) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query<RewardRow>(
        `SELECT ${rewardColumns} FROM reward
         WHERE ($1::timestamptz IS NULL OR (created_at, id) > ($1, $2::uuid))
         ORDER BY created_at, id LIMIT $3`,
        [page.cursor?.createdAt ?? null, page.cursor?.id ?? null, page.limit + 1],
      );
      const visible = result.rows.slice(0, page.limit);
      const items = await Promise.all(visible.map((row) => findSnapshot(client, row.id)));
      const last = visible.at(-1);
      return {
        items: items.filter((item): item is RewardSnapshot => item !== null),
        nextCursor:
          result.rows.length > page.limit && last
            ? Buffer.from(
                JSON.stringify({ createdAt: last.created_at.toISOString(), id: last.id }),
              ).toString('base64url')
            : null,
      };
    });
  }

  listOptions(tenantId: string): Promise<RewardCatalogOptions> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const [programs, stores] = await Promise.all([
        client.query<{ id: string; name: string; unit: 'POINTS' | 'VISITS' }>(
          `SELECT program.id, program.name, version.mode AS unit
             FROM loyalty_program program
             JOIN program_version version
               ON version.tenant_id = program.tenant_id
              AND version.program_id = program.id
              AND version.status = 'PUBLISHED'
            WHERE program.status = 'ACTIVE'
            ORDER BY program.name, program.id`,
        ),
        client.query<{ id: string; name: string }>(
          `SELECT id, name FROM store WHERE status = 'ACTIVE' ORDER BY name, id`,
        ),
      ]);
      return { programs: programs.rows, stores: stores.rows };
    });
  }

  async listCustomer(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: RewardCursor | null; now: Date },
  ): Promise<RewardPage<CustomerRewardCatalogItem>> {
    const tenantId = await withCustomerTransaction(this.pool, customerId, async (client) => {
      const membership = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM membership WHERE id = $1 AND status = 'ACTIVE'`,
        [membershipId],
      );
      return membership.rows[0]?.tenant_id ?? null;
    });
    if (!tenantId) throw new RewardError('REWARD_NOT_FOUND', 'Membership was not found.');
    return withCustomerTenantTransaction(this.pool, customerId, tenantId, async (client) => {
      const result = await client.query<CustomerCatalogRow>(
        `SELECT reward.id, reward.tenant_id, reward.program_id, reward.name,
                reward.status, reward.revision, reward.created_at, reward.updated_at,
                reward.archived_at, version.id AS version_id, version.version,
                version.unit, version.description, version.cost_units, version.conditions
         FROM reward
         JOIN reward_version version ON version.tenant_id = reward.tenant_id
          AND version.reward_id = reward.id AND version.status = 'PUBLISHED'
         WHERE reward.status = 'ACTIVE'
           AND ($1::timestamptz IS NULL OR (reward.created_at, reward.id) > ($1, $2::uuid))
         ORDER BY reward.created_at, reward.id LIMIT $3`,
        [page.cursor?.createdAt ?? null, page.cursor?.id ?? null, page.limit + 1],
      );
      const visible = result.rows.slice(0, page.limit);
      const items = await Promise.all(
        visible.map(async (row) => {
          const position = await client.query<{ available: string }>(
            `SELECT fideleo_customer_reward_available($1,$2,$3,$4)::text AS available`,
            [tenantId, membershipId, row.program_id, page.now],
          );
          const available = BigInt(position.rows[0]!.available);
          const stocks = await client.query<StockRow>(
            `SELECT stock.*, store.name AS store_name FROM reward_store_stock stock
           JOIN store ON store.tenant_id = stock.tenant_id AND store.id = stock.store_id
           WHERE stock.reward_id = $1 AND store.status = 'ACTIVE' ORDER BY store.name, store.id`,
            [row.id],
          );
          return {
            rewardId: row.id,
            rewardVersionId: row.version_id,
            name: row.name,
            description: row.description,
            version: row.version,
            unit: row.unit,
            costUnits: BigInt(row.cost_units),
            conditions: row.conditions,
            insufficientUnits: available < BigInt(row.cost_units),
            stores: stocks.rows.map((stock) => {
              const domainStock = toStock(stock);
              const stockAvailable = rewardStockAvailable(domainStock);
              return {
                storeId: stock.store_id,
                storeName: stock.store_name!,
                mode: stock.mode,
                remainingQuantity: domainStock.remainingQuantity,
                reservedQuantity: domainStock.reservedQuantity,
                availableQuantity: stockAvailable,
                exhausted: stockAvailable === 0n,
              };
            }),
          } satisfies CustomerRewardCatalogItem;
        }),
      );
      const last = visible.at(-1);
      return {
        items,
        nextCursor:
          result.rows.length > page.limit && last
            ? Buffer.from(
                JSON.stringify({ createdAt: last.created_at.toISOString(), id: last.id }),
              ).toString('base64url')
            : null,
      };
    });
  }
}
