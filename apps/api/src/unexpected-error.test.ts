import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCustomerSessions } from '../test/fake-customer-sessions';
import { FakeSessionAuthenticator } from '../test/fake-session-authenticator';
import { createApiApplication } from './app';
import { unexpectedErrorLog } from './unexpected-error';

class FailingCustomerSessions extends FakeCustomerSessions {
  override current(): Promise<never> {
    return Promise.reject(
      Object.assign(new Error('duplicate key salma@example.test'), {
        code: '23505',
        constraint: 'customer_email_key',
      }),
    );
  }
}

describe('unexpected API errors (FID-99)', () => {
  const logged = vi.fn();
  let app: Awaited<ReturnType<typeof createApiApplication>>;

  beforeEach(async () => {
    process.env.DATABASE_URL ??= 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
    process.env.REDIS_URL ??= 'redis://localhost:6379';
    const sessions = new FakeSessionAuthenticator();
    sessions.register('customer-token', 'customer', 'Customer', 'customer');
    app = await createApiApplication({
      sessionAuthenticator: sessions,
      customerSessions: new FailingCustomerSessions(),
    });
    await app.init();
    vi.spyOn(console, 'error').mockImplementation(logged);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    logged.mockReset();
    await app.close();
  });

  it('logs the code and the route, never the message nor the real URL', async () => {
    const membershipId = '6f1c2b8e-1d2a-4c3b-9e4f-5a6b7c8d9e0f';
    const response = await app.inject({
      method: 'POST',
      url: `/v1/me/memberships/${membershipId}/wallet-card`,
      headers: { authorization: 'Bearer customer-token' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('salma');
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      code: 'API_UNEXPECTED_ERROR',
      error_code: '23505',
      constraint: 'customer_email_key',
      method: 'POST',
      route: '/v1/me/memberships/:membershipId/wallet-card',
      request_id: response.headers['x-request-id'],
    });
    expect(line).not.toMatch(new RegExp(`salma|${membershipId}`, 'u'));
  });

  it('stays silent for client errors', async () => {
    const anonymous = await app.inject({
      method: 'POST',
      url: '/v1/me/memberships/x/wallet-card',
    });
    expect(anonymous.statusCode).toBe(401);
    const malformed = await app.inject({
      method: 'POST',
      url: '/v1/public/directory/search',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(malformed.statusCode).toBe(400);
    expect(logged).not.toHaveBeenCalled();
  });

  it('drops unsafe names and codes', () => {
    expect(
      unexpectedErrorLog(
        { name: 'Error: salma', code: 12 },
        { method: 'GET', route: undefined, requestId: undefined },
      ),
    ).toMatchObject({ error_name: null, error_code: null, route: null, request_id: null });
  });
});
