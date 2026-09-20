import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { parseWorkerEnvironment } from '@fideleo/config';
import {
  PostgresLoyaltyExpirationProcessor,
  PostgresOutboxDeliveryRepository,
  PostgresRedemptionExpirationProcessor,
} from '@fideleo/database';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import {
  BullMqOutboxTransport,
  OUTBOX_QUEUE_NAME,
  OutboxDispatcher,
  bullMqConnectionFromUrl,
  type OutboxJobData,
} from './outbox-dispatcher';
import { LoyaltyExpirationPoller } from './expiration-poller';
import { RedemptionExpirationPoller } from './redemption-expiration-poller';

@Module({})
class WorkerModule {}

async function bootstrap() {
  const environment = parseWorkerEnvironment(process.env);
  const context = await NestFactory.createApplicationContext(WorkerModule);
  const pool = new Pool({ connectionString: environment.DATABASE_WORKER_URL });
  const queue = new Queue<OutboxJobData>(OUTBOX_QUEUE_NAME, {
    connection: bullMqConnectionFromUrl(environment.REDIS_URL),
  });
  const dispatcher = new OutboxDispatcher(
    new PostgresOutboxDeliveryRepository(pool),
    new BullMqOutboxTransport(queue),
    {
      leaseOwner: `worker-${randomUUID()}`,
      leaseDurationMs: environment.OUTBOX_LEASE_MS,
      visibilityTimeoutMs: environment.OUTBOX_VISIBILITY_TIMEOUT_MS,
      retryDelayMs: environment.OUTBOX_RETRY_DELAY_MS,
      batchSize: environment.OUTBOX_BATCH_SIZE,
    },
  );
  const expirationPoller = new LoyaltyExpirationPoller(
    new PostgresLoyaltyExpirationProcessor(pool),
    environment.EXPIRATION_BATCH_SIZE,
  );
  const redemptionExpirationPoller = new RedemptionExpirationPoller(
    new PostgresRedemptionExpirationProcessor(pool),
    environment.EXPIRATION_BATCH_SIZE,
  );
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopping) {
      const [dispatchResult, expirationResult, redemptionResult] = await Promise.all([
        dispatcher.dispatchOnce(),
        expirationPoller.processOnce(),
        redemptionExpirationPoller.processOnce(),
      ]);
      if (
        dispatchResult.claimed === 0 &&
        expirationResult.claimedAccounts === 0 &&
        redemptionResult.claimed === 0
      ) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(environment.OUTBOX_POLL_MS, environment.EXPIRATION_POLL_MS)),
        );
      }
    }
  } finally {
    await queue.close();
    await pool.end();
    await context.close();
  }
}

bootstrap().catch(() => {
  console.error(JSON.stringify({ code: 'WORKER_FATAL', status: 'failed' }));
  process.exitCode = 1;
});
