import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createGoogleWalletCardProvider,
  createPassinstanceCardProvider,
} from '@fideleo/application';
import {
  parseGoogleWalletEnvironment,
  parsePassinstanceEnvironment,
  parseWalletImageOrigin,
  parseWorkerEnvironment,
} from '@fideleo/config';
import {
  PostgresCrmExportProcessor,
  PostgresCampaignPreparationProcessor,
  PostgresCustomerContactPurger,
  PostgresEmailDeliveryRepository,
  PostgresLoyaltyExpirationProcessor,
  PostgresOutboxDeliveryRepository,
  PostgresPosInboxProcessor,
  PostgresPosInboxRepository,
  PostgresRedemptionExpirationProcessor,
  PostgresTierReevaluationProcessor,
  PostgresWalletCardSyncRepository,
  PostgresWalletReminderRepository,
  PostgresWorkerObservabilityRepository,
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
import {
  DisabledEmailDeliveryProvider,
  DisabledWalletCardProvider,
  type WalletCardProvider,
  type WalletCardProviderKind,
} from '@fideleo/domain';
import { CustomerContactPurgePoller } from './customer-contact-purge-poller';
import { EmailDeliveryPoller } from './communications-delivery-poller';
import { LoyaltyExpirationPoller } from './expiration-poller';
import { RedemptionExpirationPoller } from './redemption-expiration-poller';
import { PosInboxPoller } from './pos-inbox-poller';
import { TierReevaluationPoller } from './tier-reevaluation-poller';
import { WalletCardSyncPoller } from './wallet-card-sync-poller';
import { WalletReminderPoller } from './wallet-reminder-poller';
import {
  failureDelayMs,
  observeWorkerIteration,
  workerObservationLog,
} from './worker-observability';

@Module({})
class WorkerModule {}

async function bootstrap() {
  const environment = parseWorkerEnvironment(process.env);
  const context = await NestFactory.createApplicationContext(WorkerModule);
  // Une base injoignable ou une requête bloquée échoue au lieu de figer le worker (FID-103).
  const limits = { connectionTimeoutMillis: 10_000, statement_timeout: 120_000 };
  const pool = new Pool({ connectionString: environment.DATABASE_WORKER_URL, ...limits });
  const runtimePool = new Pool({ connectionString: environment.DATABASE_URL, ...limits });
  // Sans écouteur, une connexion inactive coupée par PostgreSQL arrête tout le processus (FID-99).
  for (const connections of [pool, runtimePool])
    connections.on('error', () => {
      console.error(JSON.stringify({ code: 'DATABASE_POOL_CONNECTION_LOST', service: 'worker' }));
    });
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
  const communicationDelivery = new EmailDeliveryPoller(
    new PostgresEmailDeliveryRepository(pool),
    new DisabledEmailDeliveryProvider(),
    {
      owner: randomUUID(),
      leaseMs: environment.COMMUNICATION_DELIVERY_LEASE_MS,
      batchSize: environment.COMMUNICATION_DELIVERY_BATCH_SIZE,
    },
  );
  // FID-78 / FID-91 : chaque fournisseur seulement si ses secrets sont configurés.
  const googleWallet = parseGoogleWalletEnvironment(process.env);
  const appleWallet = parsePassinstanceEnvironment(process.env);
  const imageOrigin = parseWalletImageOrigin(process.env);
  const walletProviders = new Map<WalletCardProviderKind, WalletCardProvider>([
    [
      'GOOGLE_WALLET',
      googleWallet
        ? createGoogleWalletCardProvider({ ...googleWallet, imageOrigin }, fetch)
        : new DisabledWalletCardProvider('GOOGLE_WALLET'),
    ],
    [
      'APPLE_WALLET',
      appleWallet
        ? createPassinstanceCardProvider(appleWallet, fetch, imageOrigin)
        : new DisabledWalletCardProvider('APPLE_WALLET'),
    ],
  ]);
  const walletReminderRepository = new PostgresWalletReminderRepository(pool, runtimePool);
  const walletCardSync = new WalletCardSyncPoller(
    new PostgresWalletCardSyncRepository(pool, runtimePool),
    walletProviders,
    // Bail > pire durée d'un envoi Google (jeton 10 s, 4 requêtes de 15 s, un renouvellement).
    {
      owner: `wallet-worker-${randomUUID()}`,
      leaseMs: 300_000,
      batchSize: 25,
      rewardReminders: walletReminderRepository,
    },
  );
  // FID-88 : relances Wallet ; recherche des clients absents au plus toutes les 15 minutes.
  const walletReminders = new WalletReminderPoller(walletReminderRepository, walletProviders, {
    owner: `wallet-reminder-worker-${randomUUID()}`,
    leaseMs: 120_000,
    batchSize: 25,
    winbackScanMs: 15 * 60_000,
    winbackBatchSize: 500,
  });
  // FID-107 : contacts importés supprimés après 90 jours (ADR-025).
  const contactPurge = new CustomerContactPurgePoller(new PostgresCustomerContactPurger(pool));
  const observations = new PostgresWorkerObservabilityRepository(pool);
  const instanceId = randomUUID();
  let sequence = 0;
  let failures = 0;
  let stopping = false;
  let wake: (() => void) | undefined;
  const stop = () => {
    stopping = true;
    wake?.();
  };
  const pause = (delayMs: number) =>
    new Promise<void>((resolve) => {
      if (stopping) return resolve();
      const timer = setTimeout(resolve, delayMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    while (!stopping) {
      const operationId = randomUUID();
      const observation = await observeWorkerIteration({
        // La synchronisation Wallet suit le même principe que l'outbox (PostgreSQL vers un
        // système externe) et partage sa métrique, la liste des composants étant figée en base.
        outbox: async () => {
          const dispatched = await dispatcher.dispatchOnce();
          const wallet = await walletCardSync.processOnce();
          if (wallet.claimed !== 0)
            console.info(JSON.stringify({ code: 'WALLET_CARD_SYNC_ITERATION', ...wallet }));
          const reminders = await walletReminders.processOnce();
          if (reminders.claimed !== 0 || reminders.enqueued !== 0)
            console.info(JSON.stringify({ code: 'WALLET_REMINDER_ITERATION', ...reminders }));
          const purgedContacts = await contactPurge.processOnce();
          if (purgedContacts !== 0)
            console.info(JSON.stringify({ code: 'CUSTOMER_CONTACTS_PURGED', purgedContacts }));
          return dispatched.claimed + wallet.claimed + reminders.claimed + purgedContacts;
        },
        loyalty_expiration: async () => (await expirationPoller.processOnce()).claimedAccounts,
        redemption_expiration: async () => (await redemptionExpirationPoller.processOnce()).claimed,
        pos_inbox: async () => (await posInboxPoller.processOnce()).claimed,
        tier_reevaluation: async () => (await tierReevaluationPoller.processOnce()).claimed,
        crm_exports: async () => (await crmExports.processDue()).claimed,
        campaign_preparation: async () => {
          const prepared = await campaigns.processDue();
          const delivery = await communicationDelivery.processOnce();
          if (delivery.claimed !== 0)
            console.info(JSON.stringify({ code: 'COMMUNICATION_DELIVERY_ITERATION', ...delivery }));
          return prepared.claimed + delivery.claimed;
        },
      });
      sequence += 1;
      await observations.record({
        instanceId,
        sequence,
        status: observation.status,
        failedComponent: observation.failedComponent,
        failureCode: observation.failureCode,
        componentMetrics: observation.componentMetrics,
      });
      const log = workerObservationLog({ operationId, sequence, observation });
      if (observation.status === 'FAILED') console.error(JSON.stringify(log));
      else if (log.processed !== 0) console.info(JSON.stringify(log));
      if (observation.status === 'FAILED') {
        failures += 1;
        const delayMs = failureDelayMs(failures);
        // Panne durable : le processus s'arrête et repart avec des connexions neuves.
        if (delayMs === null) throw new Error('WORKER_ITERATION_FAILED');
        await pause(delayMs);
        continue;
      }
      failures = 0;
      if (Object.values(observation.componentMetrics).every(({ processed }) => processed === 0)) {
        await pause(
          Math.min(
            environment.OUTBOX_POLL_MS,
            environment.EXPIRATION_POLL_MS,
            environment.POS_INBOX_POLL_MS,
            environment.TIER_REEVALUATION_POLL_MS,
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

bootstrap().catch((error: unknown) => {
  // Type d'erreur seulement : un message peut contenir une adresse de connexion (FID-99).
  const errorName = error instanceof Error ? error.name : 'unknown';
  console.error(JSON.stringify({ code: 'WORKER_FATAL', status: 'failed', errorName }));
  process.exitCode = 1;
});
