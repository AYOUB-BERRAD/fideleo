import type { Pool } from 'pg';

export const WORKER_COMPONENTS = [
  'outbox',
  'loyalty_expiration',
  'redemption_expiration',
  'pos_inbox',
  'tier_reevaluation',
  'crm_exports',
  'campaign_preparation',
] as const;

export type WorkerComponent = (typeof WORKER_COMPONENTS)[number];

export interface WorkerComponentMetric {
  durationMs: number;
  processed: number;
}

export type WorkerComponentMetrics = Record<WorkerComponent, WorkerComponentMetric>;

export interface WorkerObservation {
  instanceId: string;
  sequence: number;
  status: 'RUNNING' | 'FAILED';
  failedComponent: WorkerComponent | null;
  failureCode: string | null;
  componentMetrics: WorkerComponentMetrics;
}

export interface WorkerOperationalHealth {
  status: 'ok' | 'degraded' | 'stalled' | 'unknown';
  code:
    | 'WORKER_OK'
    | 'WORKER_COMPONENT_FAILED'
    | 'WORKER_HEARTBEAT_STALE'
    | 'WORKER_HEARTBEAT_MISSING'
    | 'WORKER_HEALTH_UNAVAILABLE';
  observedAt: string | null;
  ageMs: number | null;
  failedComponent: WorkerComponent | null;
  failureCode: string | null;
  components: WorkerComponentMetrics | null;
  runbookRef: 'OPS-WORKER-STALLED';
}

export class PostgresWorkerObservabilityRepository {
  constructor(private readonly pool: Pool) {}

  async record(observation: WorkerObservation): Promise<void> {
    const result = await this.pool.query<{ accepted: boolean }>(
      `SELECT fideleo_record_worker_observation($1,$2,$3,$4,$5,$6) AS accepted`,
      [
        observation.instanceId,
        observation.sequence,
        observation.status,
        observation.failedComponent,
        observation.failureCode,
        JSON.stringify(observation.componentMetrics),
      ],
    );
    if (!result.rows[0]?.accepted) throw new Error('WORKER_OBSERVATION_REJECTED');
  }

  async health(maxAgeMs: number): Promise<WorkerOperationalHealth> {
    const result = await this.pool.query<{ report: WorkerOperationalHealth }>(
      'SELECT fideleo_worker_operational_health($1) AS report',
      [maxAgeMs],
    );
    return result.rows[0]!.report;
  }
}
