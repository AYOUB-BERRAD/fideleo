import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import type { SessionAuthenticator } from './authentication';
import type { CustomerSessions } from './customer-sessions';
import type { MembershipOperations } from './memberships.controller';
import type { ConsentOperations } from './consents.controller';
import type { CustomerQrOperations } from './customer-qr.controller';
import type { CustomerDataRightsOperations } from './customer-data-rights.controller';
import type { RewardGrantOperations } from './reward-grants.controller';
import type { RedemptionOperations } from './redemptions.controller';
import type { CustomerMerchantOperations } from './customer-merchants.controller';
import type { CustomerLoyaltyOperations } from './customer-loyalty.controller';
import { ProblemExceptionFilter } from './problem';
import { UnexpectedErrorFilter } from './unexpected-error';
import type { PosWebhookOperations } from './pos-webhooks.controller';
import type { TierOperations } from './tiers.controller';
import type { ChallengeOperations } from './challenges.controller';
import type { StreakOperations } from './streaks.controller';
import type { EngagementSimulationOperations } from './engagement-simulation.controller';
import type { WorkerOperationalHealth } from '@fideleo/database';
import { resolveCorrelationHeaders } from './request-correlation';

export async function createApiApplication(
  options: {
    sessionAuthenticator?: SessionAuthenticator;
    customerSessions?: CustomerSessions;
    membershipOperations?: MembershipOperations;
    consentOperations?: ConsentOperations;
    customerQrOperations?: CustomerQrOperations;
    customerDataRightsOperations?: CustomerDataRightsOperations;
    rewardGrantOperations?: RewardGrantOperations;
    redemptionOperations?: RedemptionOperations;
    customerMerchantOperations?: CustomerMerchantOperations;
    customerLoyaltyOperations?: CustomerLoyaltyOperations;
    posWebhookOperations?: PosWebhookOperations;
    tierOperations?: TierOperations;
    challengeOperations?: ChallengeOperations;
    streakOperations?: StreakOperations;
    engagementSimulationOperations?: EngagementSimulationOperations;
    workerOperationalHealth?: () => Promise<WorkerOperationalHealth>;
  } = {},
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(options),
    adapter,
    { abortOnError: false, logger: false, rawBody: true },
  );
  const fastify = adapter.getInstance();
  fastify.addHook('onRequest', (request, reply, done) => {
    const { requestId, correlationId } = resolveCorrelationHeaders({
      'x-request-id': request.headers['x-request-id'],
      'x-correlation-id': request.headers['x-correlation-id'],
    });
    request.headers['x-request-id'] = requestId;
    request.headers['x-correlation-id'] = correlationId;
    reply.header('x-request-id', requestId).header('x-correlation-id', correlationId);
    done();
  });
  const defaultJsonParser = fastify.getDefaultJsonParser('error', 'error');
  fastify.removeContentTypeParser('application/json');
  app.useBodyParser(
    'application/json',
    { bodyLimit: fastify.initialConfig.bodyLimit },
    (request, body, done) => {
      if (/^\/v1\/integrations\/pos\/[^/]+\/events(?:\?|$)/u.test(request.url)) {
        done(null, body);
        return;
      }
      defaultJsonParser(
        request as Parameters<typeof defaultJsonParser>[0],
        body.toString('utf8'),
        done,
      );
    },
  );
  app.setGlobalPrefix('v1');
  // Nest essaie le dernier filtre déclaré en premier : le filet de sécurité vient donc en tête.
  app.useGlobalFilters(
    new UnexpectedErrorFilter(app.getHttpAdapter()),
    new ProblemExceptionFilter(),
  );
  app.enableShutdownHooks();
  return app;
}
