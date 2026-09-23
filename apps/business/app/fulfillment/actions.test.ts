import { beforeEach, describe, expect, it, vi } from 'vitest';

const { withAuth } = vi.hoisted(() => ({
  withAuth: vi.fn(async () => ({ accessToken: 'staff-token' })),
}));

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth }));

import { fulfillRedemptionAction } from './actions';

function form(key: string): FormData {
  const value = new FormData();
  value.set('tenantId', '10000000-0000-4000-8000-000000000001');
  value.set('storeId', '10000000-0000-4000-8000-000000000002');
  value.set('nonce', '0123456789abcdefghijklmnopqrstuv');
  value.set('idempotencyKey', key);
  return value;
}

describe('Staff fulfillment action', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps the same command key and code after an uncertain response', async () => {
    const observed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        observed.push(new Headers(init.headers).get('idempotency-key') ?? '');
        throw new Error('response lost');
      }),
    );
    const state = await fulfillRedemptionAction(
      { error: null, success: null, values: {} },
      form('fulfillment-operation-1'),
    );
    expect(state.values).toMatchObject({
      idempotencyKey: 'fulfillment-operation-1',
      nonce: '0123456789abcdefghijklmnopqrstuv',
    });
    await fulfillRedemptionAction(state, form(state.values.idempotencyKey!));
    expect(observed).toEqual(['fulfillment-operation-1', 'fulfillment-operation-1']);
  });

  it('clears the consumed code and rotates the key after success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'EXPIRED', redemptionState: 'FULFILLED' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    const state = await fulfillRedemptionAction(
      { error: null, success: null, values: {} },
      form('fulfillment-operation-2'),
    );
    expect(state.success).toContain('FULFILLED');
    expect(state.values.nonce).toBe('');
    expect(state.values.idempotencyKey).not.toBe('fulfillment-operation-2');
  });
});
