import {
  AsyncReliabilityError,
  type ClaimedOutboxDelivery,
  type PostgresOutboxDeliveryRepository,
} from '@fideleo/database';
import type { Queue } from 'bullmq';

export const OUTBOX_QUEUE_NAME = 'fideleo-domain-events';

export interface OutboxJobData {
  eventId: string;
  consumerName: string;
}

export interface OutboxTransport {
  enqueue(delivery: ClaimedOutboxDelivery): Promise<void>;
}

export interface OutboxDeliveryStore {
  claim: PostgresOutboxDeliveryRepository['claim'];
  markEnqueued: PostgresOutboxDeliveryRepository['markEnqueued'];
  retry: PostgresOutboxDeliveryRepository['retry'];
}

export class BullMqOutboxTransport implements OutboxTransport {
  constructor(private readonly queue: Queue<OutboxJobData>) {}

  async enqueue(delivery: ClaimedOutboxDelivery): Promise<void> {
    await this.queue.add(
      'deliver-event',
      { eventId: delivery.eventId, consumerName: delivery.consumerName },
      {
        jobId: `${delivery.deliveryId}-${delivery.attemptCount}`,
        removeOnComplete: true,
        removeOnFail: 1_000,
      },
    );
  }
}

export interface DispatchBatchResult {
  claimed: number;
  enqueued: number;
  retried: number;
}

function isDeliveryLeaseLost(error: unknown): boolean {
  return error instanceof AsyncReliabilityError && error.code === 'DELIVERY_LEASE_LOST';
}

export class OutboxDispatcher {
  constructor(
    private readonly repository: OutboxDeliveryStore,
    private readonly transport: OutboxTransport,
    private readonly options: {
      leaseOwner: string;
      leaseDurationMs: number;
      visibilityTimeoutMs: number;
      retryDelayMs: number;
      batchSize: number;
      now?: () => Date;
    },
  ) {}

  async dispatchOnce(): Promise<DispatchBatchResult> {
    const now = this.options.now ?? (() => new Date());
    const claimed = await this.repository.claim({
      leaseOwner: this.options.leaseOwner,
      now: now(),
      leaseDurationMs: this.options.leaseDurationMs,
      limit: this.options.batchSize,
    });
    let enqueued = 0;
    let retried = 0;
    for (const delivery of claimed) {
      try {
        await this.transport.enqueue(delivery);
      } catch {
        const failedAt = now();
        try {
          await this.repository.retry({
            deliveryId: delivery.deliveryId,
            leaseOwner: this.options.leaseOwner,
            now: failedAt,
            availableAt: new Date(failedAt.getTime() + this.options.retryDelayMs),
            errorCode: 'QUEUE_UNAVAILABLE',
          });
          retried += 1;
        } catch (error) {
          if (!isDeliveryLeaseLost(error)) throw error;
        }
        continue;
      }

      enqueued += 1;
      const markedAt = now();
      try {
        await this.repository.markEnqueued({
          deliveryId: delivery.deliveryId,
          leaseOwner: this.options.leaseOwner,
          now: markedAt,
          visibleAgainAt: new Date(markedAt.getTime() + this.options.visibilityTimeoutMs),
        });
      } catch (error) {
        if (!isDeliveryLeaseLost(error)) throw error;
      }
    }
    return { claimed: claimed.length, enqueued, retried };
  }
}

export function bullMqConnectionFromUrl(redisUrl: string) {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: url.username || undefined,
    password: url.password || undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
    tls: url.protocol === 'rediss:' ? {} : undefined,
  };
}
