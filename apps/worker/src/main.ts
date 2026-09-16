import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { parseWorkerEnvironment } from '@fideleo/config';
import { PostgresOutboxDeliveryRepository } from '@fideleo/database';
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
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopping) {
      const result = await dispatcher.dispatchOnce();
      if (result.claimed === 0) {
        await new Promise((resolve) => setTimeout(resolve, environment.OUTBOX_POLL_MS));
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
