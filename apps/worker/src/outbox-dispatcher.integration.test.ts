import { randomUUID } from 'node:crypto';
import { AsyncReliabilityError, type ClaimedOutboxDelivery } from '@fideleo/database';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BullMqOutboxTransport,
  OutboxDispatcher,
  bullMqConnectionFromUrl,
  type OutboxDeliveryStore,
  type OutboxJobData,
  type OutboxTransport,
} from './outbox-dispatcher';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

describe('BullMQ outbox transport', () => {
  const queueName = `fid31-${randomUUID()}`;
  const queue = new Queue<OutboxJobData>(queueName, {
    connection: bullMqConnectionFromUrl(redisUrl),
  });
  const transport = new BullMqOutboxTransport(queue);
  const delivery: ClaimedOutboxDelivery = {
    deliveryId: randomUUID(),
    eventId: randomUUID(),
    consumerName: 'ledger-projector',
    tenantId: randomUUID(),
    attemptCount: 1,
    leaseExpiresAt: new Date(Date.now() + 30_000),
  };

  beforeAll(async () => {
    await queue.waitUntilReady();
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it('enqueues only the durable event identity and consumer with an attempt-stable job id', async () => {
    await transport.enqueue(delivery);
    const jobs = await queue.getJobs(['waiting']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.data).toEqual({
      eventId: delivery.eventId,
      consumerName: delivery.consumerName,
    });
    expect(Object.keys(jobs[0]?.data ?? {}).sort()).toEqual(['consumerName', 'eventId']);
    expect(jobs[0]?.id).toBe(`${delivery.deliveryId}-1`);
  });

  it('allows a later PostgreSQL attempt to enqueue a duplicate transport delivery', async () => {
    await transport.enqueue({ ...delivery, attemptCount: 2 });
    const jobs = await queue.getJobs(['waiting']);
    expect(jobs.map(({ id }) => id).sort()).toEqual([
      `${delivery.deliveryId}-1`,
      `${delivery.deliveryId}-2`,
    ]);
  });
});

describe('outbox dispatcher state transitions', () => {
  const claimed: ClaimedOutboxDelivery = {
    deliveryId: randomUUID(),
    eventId: randomUUID(),
    consumerName: 'test-consumer',
    tenantId: randomUUID(),
    attemptCount: 1,
    leaseExpiresAt: new Date('2026-09-16T17:00:30.000Z'),
  };
  const now = new Date('2026-09-16T17:00:00.000Z');

  function store(): OutboxDeliveryStore & {
    claim: ReturnType<typeof vi.fn>;
    markEnqueued: ReturnType<typeof vi.fn>;
    retry: ReturnType<typeof vi.fn>;
  } {
    return {
      claim: vi.fn().mockResolvedValue([claimed]),
      markEnqueued: vi.fn().mockResolvedValue(undefined),
      retry: vi.fn().mockResolvedValue(undefined),
    };
  }

  it('marks an enqueue with a visibility timeout so PostgreSQL can redeliver until receipt', async () => {
    const repository = store();
    const transport: OutboxTransport = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const dispatcher = new OutboxDispatcher(repository, transport, {
      leaseOwner: 'dispatcher-1',
      leaseDurationMs: 30_000,
      visibilityTimeoutMs: 60_000,
      retryDelayMs: 5_000,
      batchSize: 25,
      now: () => now,
    });
    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 1,
      retried: 0,
    });
    expect(repository.markEnqueued).toHaveBeenCalledWith({
      deliveryId: claimed.deliveryId,
      leaseOwner: 'dispatcher-1',
      now,
      visibleAgainAt: new Date('2026-09-16T17:01:00.000Z'),
    });
  });

  it('keeps the delivery retryable with a bounded code when Redis enqueue fails', async () => {
    const repository = store();
    const transport: OutboxTransport = {
      enqueue: vi.fn().mockRejectedValue(new Error('redis connection refused secret details')),
    };
    const dispatcher = new OutboxDispatcher(repository, transport, {
      leaseOwner: 'dispatcher-2',
      leaseDurationMs: 30_000,
      visibilityTimeoutMs: 60_000,
      retryDelayMs: 5_000,
      batchSize: 25,
      now: () => now,
    });
    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 0,
      retried: 1,
    });
    expect(repository.retry).toHaveBeenCalledWith({
      deliveryId: claimed.deliveryId,
      leaseOwner: 'dispatcher-2',
      now,
      availableAt: new Date('2026-09-16T17:00:05.000Z'),
      errorCode: 'QUEUE_UNAVAILABLE',
    });
    expect(JSON.stringify(repository.retry.mock.calls)).not.toContain('secret details');
  });

  it('marks only the PostgreSQL delivery retryable when the BullMQ Redis endpoint is unavailable', async () => {
    const repository = store();
    const unavailableQueue = new Queue<OutboxJobData>(`fid31-unavailable-${randomUUID()}`, {
      connection: {
        host: '127.0.0.1',
        port: 1,
        connectTimeout: 100,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        retryStrategy: () => null,
      },
    });
    unavailableQueue.on('error', () => undefined);
    const dispatcher = new OutboxDispatcher(
      repository,
      new BullMqOutboxTransport(unavailableQueue),
      {
        leaseOwner: 'dispatcher-redis-down',
        leaseDurationMs: 30_000,
        visibilityTimeoutMs: 60_000,
        retryDelayMs: 5_000,
        batchSize: 25,
        now: () => now,
      },
    );

    try {
      await expect(dispatcher.dispatchOnce()).resolves.toEqual({
        claimed: 1,
        enqueued: 0,
        retried: 1,
      });
    } finally {
      await unavailableQueue.close();
    }
    expect(repository.retry).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'QUEUE_UNAVAILABLE' }),
    );
  });

  it('accepts an ambiguous successful enqueue when the PostgreSQL lease was already lost', async () => {
    const repository = store();
    repository.markEnqueued.mockRejectedValue(
      new AsyncReliabilityError('DELIVERY_LEASE_LOST', 'The delivery lease was lost.'),
    );
    const transport: OutboxTransport = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const dispatcher = new OutboxDispatcher(repository, transport, {
      leaseOwner: 'dispatcher-mark-lost',
      leaseDurationMs: 30_000,
      visibilityTimeoutMs: 60_000,
      retryDelayMs: 5_000,
      batchSize: 25,
      now: () => now,
    });

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 1,
      retried: 0,
    });
    expect(repository.retry).not.toHaveBeenCalled();
  });

  it('does not relabel an unexpected PostgreSQL mark failure as queue unavailable', async () => {
    const repository = store();
    const databaseError = new Error('database unavailable');
    repository.markEnqueued.mockRejectedValue(databaseError);
    const transport: OutboxTransport = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const dispatcher = new OutboxDispatcher(repository, transport, {
      leaseOwner: 'dispatcher-mark-error',
      leaseDurationMs: 30_000,
      visibilityTimeoutMs: 60_000,
      retryDelayMs: 5_000,
      batchSize: 25,
      now: () => now,
    });

    await expect(dispatcher.dispatchOnce()).rejects.toBe(databaseError);
    expect(repository.retry).not.toHaveBeenCalled();
  });

  it('leaves an enqueue failure recoverable when its lease is already lost before retry', async () => {
    const repository = store();
    repository.retry.mockRejectedValue(
      new AsyncReliabilityError('DELIVERY_LEASE_LOST', 'The delivery lease was lost.'),
    );
    const transport: OutboxTransport = {
      enqueue: vi.fn().mockRejectedValue(new Error('redis unavailable')),
    };
    const dispatcher = new OutboxDispatcher(repository, transport, {
      leaseOwner: 'dispatcher-retry-lost',
      leaseDurationMs: 30_000,
      visibilityTimeoutMs: 60_000,
      retryDelayMs: 5_000,
      batchSize: 25,
      now: () => now,
    });

    await expect(dispatcher.dispatchOnce()).resolves.toEqual({
      claimed: 1,
      enqueued: 0,
      retried: 0,
    });
    expect(repository.retry).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'QUEUE_UNAVAILABLE' }),
    );
  });
});
