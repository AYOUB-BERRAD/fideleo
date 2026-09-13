import { parseApiEnvironment } from '@fideleo/config';
import Redis from 'ioredis';
import { Client } from 'pg';
import { evaluateReadiness } from './readiness';

export async function checkRuntimeDependencies() {
  const environment = parseApiEnvironment(process.env);

  return evaluateReadiness({
    postgres: async () => {
      const client = new Client({
        connectionString: environment.DATABASE_URL,
        connectionTimeoutMillis: environment.HEALTHCHECK_TIMEOUT_MS,
      });
      try {
        await client.connect();
        await client.query('SELECT 1');
      } finally {
        await client.end().catch(() => undefined);
      }
    },
    redis: async () => {
      const redis = new Redis(environment.REDIS_URL, {
        lazyConnect: true,
        connectTimeout: environment.HEALTHCHECK_TIMEOUT_MS,
        commandTimeout: environment.HEALTHCHECK_TIMEOUT_MS,
        maxRetriesPerRequest: 0,
        retryStrategy: () => null,
      });
      redis.on('error', () => undefined);
      try {
        await redis.connect();
        await redis.ping();
      } finally {
        redis.disconnect();
      }
    },
  });
}
