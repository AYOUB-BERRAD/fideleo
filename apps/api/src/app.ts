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
  } = {},
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(options),
    new FastifyAdapter(),
    { logger: false },
  );
  app.setGlobalPrefix('v1');
  app.useGlobalFilters(new ProblemExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
