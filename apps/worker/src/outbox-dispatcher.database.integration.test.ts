import { randomUUID } from 'node:crypto';
import {
  PostgresAsyncCommandExecutor,
  PostgresOutboxDeliveryRepository,
  consumeEventOnce,
  type ClaimedOutboxDelivery,
} from '@fideleo/database';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  OutboxDispatcher,
  type OutboxDeliveryStore,
  type OutboxTransport,
} from './outbox-dispatcher';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const workerUrl =
  process.env.DATABASE_WORKER_URL ??
  'postgresql://fideleo_worker:local_worker_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';

describe('PostgreSQL outbox dispatcher ambiguity recovery', () => {
  const runtimePool = new Pool({ connectionString: runtimeUrl });
  const workerPool = new Pool({ connectionString: workerUrl });
  const ownerPool = new Pool({ connectionString: migrationUrl });
  const repository = new PostgresOutboxDeliveryRepository(workerPool);
  const prefix = `fid31-review-${randomUUID().slice(0, 8)}`;
  const tenantId = randomUUID();
  const customerId = randomUUID();
  const membershipId = randomUUID();
  const programId = randomUUID();
  const accountId = randomUUID();

  beforeAll(async () => {
    const createdAt = new Date('2026-09-16T18:00:00.000Z');
    await ownerPool.query(
      `INSERT INTO tenant (
         id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
      [tenantId, 'FID-31 review', prefix, { primaryColor: '#123ABC' }, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
      [customerId, `${prefix}-subject`, `${prefix}@example.test`, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
      [membershipId, tenantId, customerId, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_program (id, tenant_id, name, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'ACTIVE', $4, $4)`,
      [programId, tenantId, `${prefix}-program`, createdAt],
    );
    await ownerPool.query(
      `INSERT INTO loyalty_account (
         id, tenant_id, membership_id, program_id, unit, balance, version, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'POINTS', 0, 0, $5, $5)`,
      [accountId, tenantId, membershipId, programId, createdAt],
    );
  });

  afterAll(async () => {
    await Promise.all([runtimePool.end(), workerPool.end(), ownerPool.end()]);
  });

  async function createLeasedDelivery(input: {
    consumerName: string;
    leaseOwner: string;
    claimedAt: Date;
    leaseExpiresAt: Date;
    availableAt: Date;
  }): Promise<ClaimedOutboxDelivery> {
    const eventId = randomUUID();
    const executor = new PostgresAsyncCommandExecutor(runtimePool, () => input.claimedAt);
    await executor.execute({
      tenantId,
      commandName: 'review.dispatch',
      idempotencyKey: randomUUID(),
      validatedRequest: { eventId },
      execute: async (context) => {
        await context.publish(
          {
            eventId,
            tenantId,
            type: 'membership.joined',
            schemaVersion: 1,
            aggregateType: 'membership',
            aggregateId: randomUUID(),
            aggregateVersion: '1',
            occurredAt: input.claimedAt.toISOString(),
            recordedAt: input.claimedAt.toISOString(),
            correlationId: randomUUID(),
            causationId: null,
            actorRef: 'test:fid31-review',
            payload: { customerId },
          },
          [input.consumerName],
        );
        return { eventId };
      },
    });

    const leased = await ownerPool.query<{
      id: string;
      attempt_count: number;
    }>(
      `UPDATE outbox_delivery
       SET status = 'LEASED', attempt_count = attempt_count + 1, available_at = $3,
           lease_owner = $4, lease_expires_at = $5, updated_at = $2
       WHERE event_id = $1 AND consumer_name = $6
       RETURNING id, attempt_count`,
      [
        eventId,
        input.claimedAt,
        input.availableAt,
        input.leaseOwner,
        input.leaseExpiresAt,
        input.consumerName,
      ],
    );
    return {
      deliveryId: leased.rows[0]!.id,
      eventId,
      consumerName: input.consumerName,
      tenantId,
      attemptCount: leased.rows[0]!.attempt_count,
      leaseExpiresAt: input.leaseExpiresAt,
    };
  }

  async function postLedgerEffect(
    client: PoolClient,
    sourceKey: string,
    recordedAt: Date,
  ): Promise<void> {
    await client.query('SELECT * FROM fideleo_post_loyalty_entry($1, $2, $3, $4, $5, $6, $7, $8)', [
      tenantId,
      randomUUID(),
      accountId,
      'CREDIT',
      '1',
      sourceKey,
      recordedAt,
      recordedAt,
    ]);
  }

  function dispatcherStore(
    delivery: ClaimedOutboxDelivery,
  ): OutboxDeliveryStore & { retry: ReturnType<typeof vi.fn>; claim: ReturnType<typeof vi.fn> } {
    return {
      claim: vi.fn().mockResolvedValueOnce([delivery]).mockResolvedValueOnce([]),
      markEnqueued: repository.markEnqueued.bind(repository),
      retry: vi.fn(repository.retry.bind(repository)),
    };
  }

  it('keeps running when a fast consumer completes the delivery before PostgreSQL mark', async () => {
    const claimedAt = new Date('2026-09-16T21:00:00.000Z');
    const consumedAt = new Date('2026-09-16T21:00:00.100Z');
    const consumerName = `${prefix}-fast-consumer`;
    const leaseOwner = `${prefix}-fast-dispatcher`;
    const delivery = await createLeasedDelivery({
      consumerName,
      leaseOwner,
      claimedAt,
      leaseExpiresAt: new Date('2026-09-16T21:00:30.000Z'),
      availableAt: new Date('2020-01-01T00:00:00.000Z'),
    });
    const sourceKey = `${prefix}:fast:${delivery.eventId}`;
    const store = dispatcherStore(delivery);
    const transport: OutboxTransport = {
      enqueue: async () => {
        await consumeEventOnce(workerPool, {
          eventId: delivery.eventId,
          consumerName,
          knownConsumers: new Set([consumerName]),
          now: consumedAt,
          effect: (client) => postLedgerEffect(client, sourceKey, consumedAt),
        });
      },
    };
    const dispatcher = new OutboxDispatcher(store, transport, {
      leaseOwner,
      leaseDurationMs: 30_000,
      visibilityTimeoutMs: 60_000,
      retryDelayMs: 5_000,
      batchSize: 1,
      now: () => claimedAt,
    });

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 1,
      retried: 0,
    });
    expect(store.retry).not.toHaveBeenCalled();
    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 0,
      enqueued: 0,
      retried: 0,
    });
    const persisted = await ownerPool.query<{ status: string; receipts: string; effects: string }>(
      `SELECT delivery.status,
              (SELECT count(*) FROM consumer_receipt
               WHERE event_id = delivery.event_id AND consumer_name = delivery.consumer_name)::text
                AS receipts,
              (SELECT count(*) FROM ledger_entry WHERE source_key = $2)::text AS effects
       FROM outbox_delivery delivery WHERE delivery.id = $1`,
      [delivery.deliveryId, sourceKey],
    );
    expect(persisted.rows[0]).toEqual({ status: 'COMPLETED', receipts: '1', effects: '1' });
  });

  it('accepts lease expiry after enqueue and lets a later dispatcher reclaim the delivery', async () => {
    const claimedAt = new Date('2026-09-16T22:00:00.000Z');
    const markAt = new Date('2026-09-16T22:00:01.001Z');
    const consumerName = `${prefix}-expired-mark`;
    const leaseOwner = `${prefix}-expired-dispatcher`;
    const delivery = await createLeasedDelivery({
      consumerName,
      leaseOwner,
      claimedAt,
      leaseExpiresAt: new Date('2026-09-16T22:00:01.000Z'),
      availableAt: new Date('2020-01-02T00:00:00.000Z'),
    });
    const store = dispatcherStore(delivery);
    const times = [claimedAt, markAt];
    const dispatcher = new OutboxDispatcher(
      store,
      { enqueue: vi.fn().mockResolvedValue(undefined) },
      {
        leaseOwner,
        leaseDurationMs: 1_000,
        visibilityTimeoutMs: 60_000,
        retryDelayMs: 5_000,
        batchSize: 1,
        now: () => times.shift()!,
      },
    );

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 1,
      retried: 0,
    });
    expect(store.retry).not.toHaveBeenCalled();
    expect(
      (
        await ownerPool.query<{ status: string }>(
          'SELECT status FROM outbox_delivery WHERE id = $1',
          [delivery.deliveryId],
        )
      ).rows[0]?.status,
    ).toBe('LEASED');

    const recovered = await repository.claim({
      leaseOwner: `${prefix}-expired-recovery`,
      now: new Date('2026-09-16T22:00:01.002Z'),
      leaseDurationMs: 30_000,
      limit: 1,
    });
    expect(recovered.map(({ deliveryId }) => deliveryId)).toEqual([delivery.deliveryId]);

    const sourceKey = `${prefix}:expired:${delivery.eventId}`;
    const results = await Promise.all(
      Array.from({ length: 2 }, () =>
        consumeEventOnce(workerPool, {
          eventId: delivery.eventId,
          consumerName,
          knownConsumers: new Set([consumerName]),
          now: new Date('2026-09-16T22:00:02.000Z'),
          effect: (client) =>
            postLedgerEffect(client, sourceKey, new Date('2026-09-16T22:00:02.000Z')),
        }),
      ),
    );
    expect(results.filter(({ alreadyProcessed }) => !alreadyProcessed)).toHaveLength(1);
    expect(results.filter(({ alreadyProcessed }) => alreadyProcessed)).toHaveLength(1);
    expect(
      (
        await ownerPool.query<{ count: string }>(
          'SELECT count(*) FROM ledger_entry WHERE source_key = $1',
          [sourceKey],
        )
      ).rows[0]?.count,
    ).toBe('1');
  });

  it('keeps an enqueue failure reclaimable when the retry lease has already expired', async () => {
    const claimedAt = new Date('2026-09-16T23:00:00.000Z');
    const retryAt = new Date('2026-09-16T23:00:01.001Z');
    const consumerName = `${prefix}-expired-retry`;
    const leaseOwner = `${prefix}-failed-dispatcher`;
    const delivery = await createLeasedDelivery({
      consumerName,
      leaseOwner,
      claimedAt,
      leaseExpiresAt: new Date('2026-09-16T23:00:01.000Z'),
      availableAt: new Date('2020-01-03T00:00:00.000Z'),
    });
    const store = dispatcherStore(delivery);
    const times = [claimedAt, retryAt];
    const dispatcher = new OutboxDispatcher(
      store,
      { enqueue: vi.fn().mockRejectedValue(new Error('redis unavailable secret detail')) },
      {
        leaseOwner,
        leaseDurationMs: 1_000,
        visibilityTimeoutMs: 60_000,
        retryDelayMs: 5_000,
        batchSize: 1,
        now: () => times.shift()!,
      },
    );

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 0,
      retried: 0,
    });
    expect(store.retry).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'QUEUE_UNAVAILABLE' }),
    );
    expect(JSON.stringify(store.retry.mock.calls)).not.toContain('secret detail');

    const recovered = await repository.claim({
      leaseOwner: `${prefix}-retry-recovery`,
      now: new Date('2026-09-16T23:00:01.002Z'),
      leaseDurationMs: 30_000,
      limit: 1,
    });
    expect(recovered.map(({ deliveryId }) => deliveryId)).toEqual([delivery.deliveryId]);
  });
});
