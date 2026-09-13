import { describe, expect, it } from 'vitest';
import { evaluateReadiness } from './readiness';

describe('evaluateReadiness', () => {
  it('is ready only when PostgreSQL and Redis answer', async () => {
    await expect(
      evaluateReadiness({
        postgres: async () => undefined,
        redis: async () => undefined,
      }),
    ).resolves.toEqual({ status: 'ready', checks: { postgres: 'up', redis: 'up' } });
  });

  it('reports each unavailable dependency without exposing its error', async () => {
    await expect(
      evaluateReadiness({
        postgres: async () => {
          throw new Error('postgresql://user:secret@example.invalid/database');
        },
        redis: async () => undefined,
      }),
    ).resolves.toEqual({ status: 'not_ready', checks: { postgres: 'down', redis: 'up' } });
  });
});
