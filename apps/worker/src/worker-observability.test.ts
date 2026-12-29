import { describe, expect, it } from 'vitest';
import {
  failureDelayMs,
  observeWorkerIteration,
  workerObservationLog,
} from './worker-observability';

const operations = (override: Partial<Parameters<typeof observeWorkerIteration>[0]> = {}) => ({
  outbox: async () => 1,
  loyalty_expiration: async () => 0,
  redemption_expiration: async () => 0,
  pos_inbox: async () => 2,
  tier_reevaluation: async () => 0,
  crm_exports: async () => 0,
  campaign_preparation: async () => 0,
  ...override,
});

describe('worker observability', () => {
  it('records bounded per-component counts without business payloads', async () => {
    const observation = await observeWorkerIteration(operations(), () => 10);
    expect(observation).toMatchObject({
      status: 'RUNNING',
      failedComponent: null,
      failureCode: null,
      componentMetrics: {
        outbox: { durationMs: 0, processed: 1 },
        pos_inbox: { durationMs: 0, processed: 2 },
      },
    });
  });

  it('waits longer after each failure, then lets the supervisor restart (FID-103)', () => {
    expect([1, 2, 3, 4, 5, 9, 10].map(failureDelayMs)).toEqual([
      1_000,
      2_000,
      4_000,
      8_000,
      15_000,
      15_000,
      null,
    ]);
  });

  it('reduces failures to a fixed component code and never retains the error', async () => {
    const observation = await observeWorkerIteration(
      operations({
        crm_exports: async () => {
          throw new Error('postgresql://admin:secret@example.test/customer@example.test');
        },
      }),
      () => 10,
    );
    expect(observation).toMatchObject({
      status: 'FAILED',
      failedComponent: 'crm_exports',
      failureCode: 'CRM_EXPORTS_FAILED',
    });
    const log = workerObservationLog({
      operationId: '26876d80-eafd-4e25-83d5-214349dfdbd8',
      sequence: 4,
      observation,
    });
    expect(JSON.stringify({ observation, log })).not.toContain('secret');
    expect(log).toMatchObject({
      code: 'WORKER_ITERATION_FAILED',
      failed_component: 'crm_exports',
      processed: 3,
    });
  });
});
