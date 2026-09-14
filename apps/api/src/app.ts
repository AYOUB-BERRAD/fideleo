import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import type { SessionAuthenticator } from './authentication';
import type { CustomerSessions } from './customer-sessions';
import { ProblemExceptionFilter } from './problem';

export async function createApiApplication(
  options: {
    sessionAuthenticator?: SessionAuthenticator;
    customerSessions?: CustomerSessions;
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
