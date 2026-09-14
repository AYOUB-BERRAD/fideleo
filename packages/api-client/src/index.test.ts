import { describe, expect, it } from 'vitest';
import { createFideleoApiClient, type components } from './index';

describe('generated Fideleo API client', () => {
  it('executes a typed operation from the canonical OpenAPI paths', async () => {
    const liveness: components['schemas']['Liveness'] = {
      service: 'fideleo-api',
      stage: 'scaffold',
      status: 'ok',
    };
    const requests: string[] = [];
    const client = createFideleoApiClient({
      baseUrl: 'https://api.example.test/v1',
      fetch: async (request) => {
        requests.push(request.url);
        return new Response(JSON.stringify(liveness), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        });
      },
    });

    const { data, error, response } = await client.GET('/health/live');

    expect(error).toBeUndefined();
    expect(response.status).toBe(200);
    expect(data).toEqual(liveness);
    expect(requests).toEqual(['https://api.example.test/v1/health/live']);
  });
});
