import 'reflect-metadata';
import { parseRuntimeEnvironment } from '@fideleo/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Module({})
class WorkerModule {}

// Do not acknowledge real queues until durable consumers and receipts exist (US-018).
async function bootstrap() {
  parseRuntimeEnvironment(process.env);
  const context = await NestFactory.createApplicationContext(WorkerModule);
  await context.close();
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
