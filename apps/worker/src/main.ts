import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { parseWorkerEnvironment } from '@fideleo/config';
import {
  PostgresCrmExportProcessor,
  PostgresCampaignPreparationProcessor,
  PostgresLoyaltyExpirationProcessor,
  PostgresOutboxDeliveryRepository,
  PostgresPosInboxProcessor,
  PostgresPosInboxRepository,
  PostgresRedemptionExpirationProcessor,
  PostgresTierReevaluationProcessor,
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
import { PosInboxPoller } from './pos-inbox-poller';
import { TierReevaluationPoller } from './tier-reevaluation-poller';

@Module({})
class WorkerModule {}

async function bootstrap() {
  const environment = parseWorkerEnvironment(process.env);
  const context = await NestFactory.createApplicationContext(WorkerModule);
  const pool = new Pool({ connectionString: environment.DATABASE_WORKER_URL });
  const runtimePool = new Pool({ connectionString: environment.DATABASE_URL });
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
  const posInboxPoller = new PosInboxPoller(
    new PostgresPosInboxProcessor(new PostgresPosInboxRepository(pool, runtimePool), runtimePool, {
      leaseOwner: `pos-worker-${randomUUID()}`,
      leaseMs: environment.POS_INBOX_LEASE_MS,
      retryMs: environment.POS_INBOX_RETRY_MS,
      batchSize: environment.POS_INBOX_BATCH_SIZE,
    }),
  );
  const tierReevaluationPoller = new TierReevaluationPoller(
    new PostgresTierReevaluationProcessor(pool),
    environment.TIER_REEVALUATION_BATCH_SIZE,
    { retryDelayMs: environment.TIER_REEVALUATION_POLL_MS },
  );
  const crmExports = new PostgresCrmExportProcessor(pool, runtimePool);
  const campaigns = new PostgresCampaignPreparationProcessor(pool);
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopping) {
      const [
        dispatchResult,
        expirationResult,
        redemptionResult,
        posResult,
        tierResult,
        crmResult,
        campaignResult,
      ] = await Promise.all([
        dispatcher.dispatchOnce(),
        expirationPoller.processOnce(),
        redemptionExpirationPoller.processOnce(),
        posInboxPoller.processOnce(),
        tierReevaluationPoller.processOnce(),
        crmExports.processDue(),
        campaigns.processDue(),
      ]);
      if (
        dispatchResult.claimed === 0 &&
        expirationResult.claimedAccounts === 0 &&
        redemptionResult.claimed === 0 &&
        posResult.claimed === 0 &&
        tierResult.claimed === 0 &&
        crmResult.claimed === 0 &&
        campaignResult.claimed === 0
      ) {
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            Math.min(
              environment.OUTBOX_POLL_MS,
              environment.EXPIRATION_POLL_MS,
              environment.POS_INBOX_POLL_MS,
              environment.TIER_REEVALUATION_POLL_MS,
            ),
          ),
        );
      }
    }
  } finally {
    await queue.close();
    await runtimePool.end();
    await pool.end();
    await context.close();
  }
}

bootstrap().catch(() => {
  console.error(JSON.stringify({ code: 'WORKER_FATAL', status: 'failed' }));
  process.exitCode = 1;
});
