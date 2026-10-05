import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkerOperationalHealth } from '@fideleo/database';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';

describe('worker operational health API', () => {
  let server: FastifyInstance;
  let closeApplication: (() => Promise<void>) | undefined;
  let report: WorkerOperationalHealth = {
    status: 'stalled',
    code: 'WORKER_HEARTBEAT_STALE',
    observedAt: '2026-10-05T12:00:00.000Z',
    ageMs: 2_000,
    failedComponent: null,
    failureCode: null,
    components: null,
    runbookRef: 'OPS-WORKER-STALLED',
  };

  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const application = await createApiApplication({
      sessionAuthenticator: new FakeSessionAuthenticator(),
      customerSessions: new FakeCustomerSessions(),
      workerOperationalHealth: async () => report,
    });
    await application.init();
    server = application.getHttpAdapter().getInstance() as FastifyInstance;
    await server.ready();
    closeApplication = () => application.close();
  });

  afterAll(async () => {
    await closeApplication?.();
  });

  it('returns a safe 503 for a stale heartbeat, then 200 after a fresh observation', async () => {
    const stale = await server.inject({ method: 'GET', url: '/v1/health/operations' });
    expect(stale.statusCode, stale.body).toBe(503);
    expect(stale.json()).toMatchObject({
      status: 'stalled',
      code: 'WORKER_HEARTBEAT_STALE',
      runbookRef: 'OPS-WORKER-STALLED',
    });
    expect(stale.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    expect(stale.headers['x-correlation-id']).toBe(stale.headers['x-request-id']);
    expect(stale.headers['cache-control']).toBe('no-store');
    expect(stale.body).not.toContain('instanceId');

    report = {
      status: 'ok',
      code: 'WORKER_OK',
      observedAt: '2026-10-05T12:00:01.000Z',
      ageMs: 10,
      failedComponent: null,
      failureCode: null,
      components: null,
      runbookRef: 'OPS-WORKER-STALLED',
    };
    const healthy = await server.inject({
      method: 'GET',
      url: '/v1/health/operations',
      headers: {
        'x-request-id': 'f3657777-9940-4594-afde-fb8be282a276',
        'x-correlation-id': '8bf9dfd5-7e39-4e74-bc1d-13705098b92e',
      },
    });
    expect(healthy.statusCode).toBe(200);
    expect(healthy.headers['cache-control']).toBe('no-store');
    expect(healthy.headers['x-request-id']).toBe('f3657777-9940-4594-afde-fb8be282a276');
    expect(healthy.headers['x-correlation-id']).toBe('8bf9dfd5-7e39-4e74-bc1d-13705098b92e');
    expect(healthy.json()).toMatchObject({ status: 'ok', code: 'WORKER_OK' });
    expect(healthy.body).not.toContain('instanceId');
  });
});
