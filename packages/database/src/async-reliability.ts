import { createHash, randomUUID } from 'node:crypto';
import { parseDomainEvent, type DomainEvent } from '@fideleo/contracts';
import type { Pool, PoolClient } from 'pg';
import { rollback, withTenantTransaction } from './tenant-context';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type AsyncReliabilityErrorCode =
  | 'CONSUMER_UNKNOWN'
  | 'DELIVERY_LEASE_LOST'
  | 'DELIVERY_NOT_FOUND'
  | 'EVENT_INVALID'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'IDEMPOTENCY_NOT_REPLAYABLE';

export class AsyncReliabilityError extends Error {
  constructor(
    public readonly code: AsyncReliabilityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AsyncReliabilityError';
  }
}

function normalizeJson(value: unknown, seen: Set<object>): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Canonical JSON accepts only finite numbers.');
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new TypeError('Canonical JSON accepts only JSON-compatible validated values.');
  }
  if (seen.has(value)) throw new TypeError('Canonical JSON cannot contain cycles.');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => normalizeJson(item, seen));
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Canonical JSON accepts only plain validated DTO objects.');
    }
    const normalized: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value).sort()) {
      normalized[key] = normalizeJson((value as Record<string, unknown>)[key], seen);
    }
    return normalized;
  } finally {
    seen.delete(value);
  }
}

/** Canonical JSON for already validated DTOs: recursive object-key ordering and lossless strings. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalizeJson(value, new Set()));
}

export function canonicalRequestHash(validatedDto: unknown): string {
  return createHash('sha256').update(canonicalJson(validatedDto), 'utf8').digest('hex');
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

const commandAttempts = 3;

/** PostgreSQL a annulé la transaction pour débloquer les autres : la rejouer est sûr (FID-103). */
function isTransientConflict(error: unknown): boolean {
  return ['40P01', '40001'].includes(postgresErrorCode(error) ?? '');
}

function mapReliabilityError(error: unknown): never {
  switch (postgresErrorCode(error)) {
    case 'P3101':
      throw new AsyncReliabilityError(
        'IDEMPOTENCY_KEY_REUSED',
        'The idempotency key was already used with different command content.',
      );
    case 'P3102':
      throw new AsyncReliabilityError(
        'IDEMPOTENCY_NOT_REPLAYABLE',
        'The idempotency command cannot be replayed.',
      );
    case 'P3103':
      throw new AsyncReliabilityError('EVENT_INVALID', 'The durable event input is invalid.');
    case 'P3104':
      throw new AsyncReliabilityError('DELIVERY_NOT_FOUND', 'The delivery is not available.');
    case 'P3105':
      throw new AsyncReliabilityError('DELIVERY_LEASE_LOST', 'The delivery lease was lost.');
    default:
      throw error;
  }
}

interface BeginCommandRow {
  command_action: 'EXECUTE' | 'REPLAY';
  reservation_token: string | null;
  command_result: JsonValue | null;
}

export interface IdempotentCommandContext {
  readonly client: PoolClient;
  publish(event: DomainEvent, consumerNames: readonly string[]): Promise<void>;
  replayFrom(existingCommandId: string, aggregateId: string): Promise<JsonValue>;
}

export interface ExecuteIdempotentCommandInput<Result> {
  tenantId: string;
  commandName: string;
  idempotencyKey: string;
  validatedRequest: unknown;
  execute(context: IdempotentCommandContext): Promise<Result>;
}

export interface IdempotentCommandResult<Result> {
  replayed: boolean;
  result: Result;
}

/**
 * Runs reservation, business callback, outbox writes and replayable result in one PostgreSQL
 * transaction. The callback must use context.client for every business write.
 */
export class PostgresAsyncCommandExecutor {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
  ) {}

  async execute<Result>(
    input: ExecuteIdempotentCommandInput<Result>,
  ): Promise<IdempotentCommandResult<Result>> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.executeOnce(input);
      } catch (error) {
        if (attempt >= commandAttempts || !isTransientConflict(error)) throw error;
      }
    }
  }

  private async executeOnce<Result>(
    input: ExecuteIdempotentCommandInput<Result>,
  ): Promise<IdempotentCommandResult<Result>> {
    const requestHash = canonicalRequestHash(input.validatedRequest);
    try {
      return await withTenantTransaction(this.pool, input.tenantId, async (client) => {
        const startedAt = this.now();
        const reservation = this.uuid();
        const begin = await client.query<BeginCommandRow>(
          `SELECT * FROM fideleo_begin_idempotent_command($1, $2, $3, $4, $5, $6, $7)`,
          [
            input.tenantId,
            this.uuid(),
            input.commandName,
            input.idempotencyKey,
            requestHash,
            reservation,
            startedAt,
          ],
        );
        const row = begin.rows[0]!;
        if (row.command_action === 'REPLAY') {
          return { replayed: true, result: row.command_result as Result };
        }
        const reservationToken = row.reservation_token;
        if (!reservationToken) {
          throw new AsyncReliabilityError(
            'IDEMPOTENCY_NOT_REPLAYABLE',
            'The idempotency reservation is missing.',
          );
        }

        let published = 0;
        let sourceReplay: JsonValue | undefined;
        const context: IdempotentCommandContext = {
          client,
          publish: async (event, consumerNames) => {
            const parsed = parseDomainEvent(event);
            if (parsed.tenantId !== input.tenantId) {
              throw new AsyncReliabilityError('EVENT_INVALID', 'The event tenant is invalid.');
            }
            const normalizedConsumers = [...consumerNames];
            const deliveryIds = normalizedConsumers.map(() => this.uuid());
            const createdAt = this.now();
            await client.query(
              `SELECT fideleo_append_outbox_event(
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
               )`,
              [
                input.tenantId,
                reservationToken,
                parsed.eventId,
                parsed.type,
                parsed.schemaVersion,
                parsed.aggregateType,
                parsed.aggregateId,
                parsed.aggregateVersion,
                parsed.occurredAt,
                parsed.recordedAt,
                parsed.correlationId,
                parsed.causationId,
                parsed.actorRef,
                parsed.payload,
                deliveryIds,
                normalizedConsumers,
                createdAt,
              ],
            );
            published += 1;
          },
          replayFrom: async (existingCommandId, aggregateId) => {
            if (published !== 0 || sourceReplay !== undefined) {
              throw new AsyncReliabilityError(
                'EVENT_INVALID',
                'A command replay cannot also publish a durable event.',
              );
            }
            const replay = await client.query<{ command_result: JsonValue }>(
              `SELECT fideleo_complete_idempotent_replay($1, $2, $3, $4, $5)
                 AS command_result`,
              [input.tenantId, reservationToken, existingCommandId, aggregateId, this.now()],
            );
            sourceReplay = replay.rows[0]!.command_result;
            return sourceReplay;
          },
        };

        const result = await input.execute(context);
        if (sourceReplay !== undefined) {
          if (canonicalJson(result) !== canonicalJson(sourceReplay)) {
            throw new AsyncReliabilityError(
              'EVENT_INVALID',
              'A source replay must return the original durable result.',
            );
          }
          return { replayed: true, result };
        }
        if (published === 0) {
          throw new AsyncReliabilityError(
            'EVENT_INVALID',
            'An idempotent business command must publish at least one durable event.',
          );
        }
        const normalizedResult = JSON.parse(canonicalJson(result)) as Result;
        await client.query('SELECT fideleo_complete_idempotent_command($1, $2, $3, $4)', [
          input.tenantId,
          reservationToken,
          normalizedResult,
          this.now(),
        ]);
        return { replayed: false, result: normalizedResult };
      });
    } catch (error) {
      return mapReliabilityError(error);
    }
  }
}

export interface ClaimedOutboxDelivery {
  deliveryId: string;
  eventId: string;
  consumerName: string;
  tenantId: string;
  attemptCount: number;
  leaseExpiresAt: Date;
}

interface ClaimRow {
  delivery_id: string;
  event_id: string;
  consumer_name: string;
  tenant_id: string;
  attempt_count: number;
  lease_expires_at: Date;
}

export class PostgresOutboxDeliveryRepository {
  constructor(private readonly workerPool: Pool) {}

  async claim(input: {
    leaseOwner: string;
    now: Date;
    leaseDurationMs: number;
    limit: number;
  }): Promise<ClaimedOutboxDelivery[]> {
    try {
      const result = await this.workerPool.query<ClaimRow>(
        `SELECT * FROM fideleo_claim_outbox_deliveries($1, $2, $3::interval, $4)`,
        [input.leaseOwner, input.now, `${input.leaseDurationMs} milliseconds`, input.limit],
      );
      return result.rows.map((row) => ({
        deliveryId: row.delivery_id,
        eventId: row.event_id,
        consumerName: row.consumer_name,
        tenantId: row.tenant_id,
        attemptCount: row.attempt_count,
        leaseExpiresAt: row.lease_expires_at,
      }));
    } catch (error) {
      return mapReliabilityError(error);
    }
  }

  async markEnqueued(input: {
    deliveryId: string;
    leaseOwner: string;
    now: Date;
    visibleAgainAt: Date;
  }): Promise<void> {
    try {
      await this.workerPool.query('SELECT fideleo_mark_outbox_enqueued($1, $2, $3, $4)', [
        input.deliveryId,
        input.leaseOwner,
        input.now,
        input.visibleAgainAt,
      ]);
    } catch (error) {
      return mapReliabilityError(error);
    }
  }

  async retry(input: {
    deliveryId: string;
    leaseOwner: string;
    now: Date;
    availableAt: Date;
    errorCode: string;
  }): Promise<void> {
    try {
      await this.workerPool.query('SELECT fideleo_retry_outbox_delivery($1, $2, $3, $4, $5)', [
        input.deliveryId,
        input.leaseOwner,
        input.now,
        input.availableAt,
        input.errorCode,
      ]);
    } catch (error) {
      return mapReliabilityError(error);
    }
  }
}

interface ConsumptionRow {
  already_processed: boolean;
  tenant_id: string;
  event_type: string;
  event_version: number;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: string;
  occurred_at: Date;
  recorded_at: Date;
  correlation_id: string;
  causation_id: string | null;
  actor_ref: string;
  payload: JsonValue;
}

export interface ConsumeEventOnceResult {
  alreadyProcessed: boolean;
  event: DomainEvent;
}

export async function consumeEventOnce(
  workerPool: Pool,
  input: {
    eventId: string;
    consumerName: string;
    knownConsumers: ReadonlySet<string>;
    now?: Date;
    effect(client: PoolClient, event: DomainEvent): Promise<void>;
  },
): Promise<ConsumeEventOnceResult> {
  if (!input.knownConsumers.has(input.consumerName)) {
    throw new AsyncReliabilityError('CONSUMER_UNKNOWN', 'The event consumer is not registered.');
  }
  const client = await workerPool.connect();
  let broken: Error | undefined;
  const receiptToken = randomUUID();
  const now = input.now ?? new Date();
  try {
    await client.query('BEGIN');
    const prepared = await client.query<ConsumptionRow>(
      'SELECT * FROM fideleo_prepare_event_consumption($1, $2, $3, $4)',
      [input.eventId, input.consumerName, receiptToken, now],
    );
    const row = prepared.rows[0]!;
    let event: DomainEvent;
    try {
      event = parseDomainEvent({
        eventId: input.eventId,
        tenantId: row.tenant_id,
        type: row.event_type,
        schemaVersion: row.event_version,
        aggregateType: row.aggregate_type,
        aggregateId: row.aggregate_id,
        aggregateVersion: row.aggregate_version,
        occurredAt: row.occurred_at.toISOString(),
        recordedAt: row.recorded_at.toISOString(),
        correlationId: row.correlation_id,
        causationId: row.causation_id,
        actorRef: row.actor_ref,
        payload: row.payload,
      });
    } catch {
      throw new AsyncReliabilityError('EVENT_INVALID', 'The stored event envelope is invalid.');
    }
    if (!row.already_processed) {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [row.tenant_id]);
      await input.effect(client, event);
      await client.query('SELECT fideleo_complete_event_consumption($1, $2, $3, $4)', [
        input.eventId,
        input.consumerName,
        receiptToken,
        now,
      ]);
    }
    await client.query('COMMIT');
    return { alreadyProcessed: row.already_processed, event };
  } catch (error) {
    broken = await rollback(client);
    if (error instanceof AsyncReliabilityError) throw error;
    return mapReliabilityError(error);
  } finally {
    client.release(broken);
  }
}
