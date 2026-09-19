import { beforeEach, describe, expect, it, vi } from 'vitest';

const { withAuth, revalidatePath } = vi.hoisted(() => ({
  withAuth: vi.fn(async () => ({ accessToken: 'test-token' })),
  revalidatePath: vi.fn(),
}));

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth }));
vi.mock('next/cache', () => ({ revalidatePath }));

import { createRewardAction } from './actions';

function creation(key: string, name = 'Café offert'): FormData {
  const form = new FormData();
  for (const [field, value] of Object.entries({
    tenantId: '5dc74e93-385a-4cac-955c-938e12ee8c90',
    idempotencyKey: key,
    programId: '6e3d36e0-a778-4169-aefe-66254b9a2cf7',
    name,
    unit: 'POINTS',
    description: 'Un café.',
    costUnits: '10',
    conditionSummary: '',
  })) {
    form.set(field, value);
  }
  return form;
}

describe('B10 reward actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reuses the operation key after an uncertain network failure', async () => {
    const observed: string[] = [];
    const committed = new Set<string>();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementationOnce(async (_url: string, init: RequestInit) => {
          const key = new Headers(init.headers).get('idempotency-key') ?? '';
          observed.push(key);
          committed.add(key);
          throw new Error('response lost after commit');
        })
        .mockImplementationOnce(async (_url: string, init: RequestInit) => {
          const key = new Headers(init.headers).get('idempotency-key') ?? '';
          observed.push(key);
          committed.add(key);
          return new Response('{}', { status: 201 });
        }),
    );

    const initial = { error: null, success: null, values: {} };
    const first = await createRewardAction(initial, creation('logical-operation-1'));
    expect(first.error).toContain('indisponible');
    await createRewardAction(first, creation(first.values.idempotencyKey!));

    expect(observed).toEqual(['logical-operation-1', 'logical-operation-1']);
    expect(committed.size).toBe(1);
  });

  it('keeps a conflicting payload on the same key until a new operation is explicit', async () => {
    const observed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        observed.push(new Headers(init.headers).get('idempotency-key') ?? '');
        return new Response(
          JSON.stringify({
            code: 'IDEMPOTENCY_KEY_REUSED',
            detail: 'Cette clé appartient à un contenu différent.',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const state = await createRewardAction(
      { error: null, success: null, values: {} },
      creation('logical-operation-2', 'Autre café'),
    );

    expect(observed).toEqual(['logical-operation-2']);
    expect(state.values).toMatchObject({
      idempotencyKey: 'logical-operation-2',
      name: 'Autre café',
    });
    expect(state.error).toContain('contenu différent');
  });

  it('uses a new key only when the user explicitly starts a new operation', async () => {
    const observed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        observed.push(new Headers(init.headers).get('idempotency-key') ?? '');
        return new Response('{}', { status: 201 });
      }),
    );
    const form = creation('logical-operation-3');
    form.set('operationIntent', 'NEW');

    await createRewardAction({ error: 'conflit', success: null, values: {} }, form);

    expect(observed[0]).not.toBe('logical-operation-3');
    expect(observed[0]).toMatch(/^[0-9a-f-]{36}$/u);
  });
});
