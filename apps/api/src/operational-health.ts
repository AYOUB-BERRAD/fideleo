import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { parseApiEnvironment } from '@fideleo/config';
import {
  PostgresWorkerObservabilityRepository,
  type WorkerOperationalHealth,
} from '@fideleo/database';
import { Pool } from 'pg';

@Injectable()
export class OperationalHealthDependencies implements OnModuleDestroy {
  private readonly environment = parseApiEnvironment(process.env);
  private readonly pool = new Pool({
    connectionString: this.environment.DATABASE_URL,
    connectionTimeoutMillis: this.environment.HEALTHCHECK_TIMEOUT_MS,
    statement_timeout: this.environment.HEALTHCHECK_TIMEOUT_MS,
    max: 1,
  });
  private readonly repository = new PostgresWorkerObservabilityRepository(this.pool);

  async check(): Promise<WorkerOperationalHealth> {
    try {
      return await this.repository.health(this.environment.WORKER_HEARTBEAT_MAX_AGE_MS);
    } catch {
      return {
        status: 'unknown',
        code: 'WORKER_HEALTH_UNAVAILABLE',
        observedAt: null,
        ageMs: null,
        failedComponent: null,
        failureCode: null,
        components: null,
        runbookRef: 'OPS-WORKER-STALLED',
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}
