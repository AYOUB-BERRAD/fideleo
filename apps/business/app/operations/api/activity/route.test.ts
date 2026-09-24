import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ProxyModule from '../proxy';
import { operationApiRequest } from '../proxy';
import { POST } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));

vi.mock('../proxy', async (importOriginal) => {
  const actual = await importOriginal<typeof ProxyModule>();
  return {
    ...actual,
    operationApiRequest: vi.fn(async () => new Response('{}', { status: 201 }) as never),
  };
});

const intent = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  storeId: '20000000-0000-4000-8000-000000000001',
  membershipId: '30000000-0000-4000-8000-000000000001',
  operationKey: '40000000-0000-4000-8000-000000000001',
  occurredAt: '2026-09-24T14:15:16.123Z',
} as const;

function request(body: object): Request {
  return new Request('http://business.test/operations/api/activity', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Business Activity operation proxy', () => {
  beforeEach(() => vi.mocked(operationApiRequest).mockClear());

  it('forwards the exact same immutable visit intention on a lost-response retry', async () => {
    await POST(request({ ...intent, sourceRef: 'untrusted-browser-value' }));
    await POST(request({ ...intent, sourceRef: 'another-untrusted-value' }));

    expect(operationApiRequest).toHaveBeenCalledTimes(2);
    const forwarded = vi.mocked(operationApiRequest).mock.calls.map(([path, init]) => ({
      path,
      headers: init?.headers,
      body: JSON.parse(String(init?.body)) as unknown,
    }));
    expect(forwarded).toEqual([
      {
        path: '/business/activities',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': intent.operationKey,
          'x-tenant-id': intent.tenantId,
        },
        body: {
          source: 'STAFF',
          kind: 'VISIT',
          sourceRef: `staff-operation:${intent.operationKey}`,
          membershipId: intent.membershipId,
          storeId: intent.storeId,
          occurredAt: intent.occurredAt,
        },
      },
      {
        path: '/business/activities',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': intent.operationKey,
          'x-tenant-id': intent.tenantId,
        },
        body: {
          source: 'STAFF',
          kind: 'VISIT',
          sourceRef: `staff-operation:${intent.operationKey}`,
          membershipId: intent.membershipId,
          storeId: intent.storeId,
          occurredAt: intent.occurredAt,
        },
      },
    ]);
  });

  it.each([
    '',
    '2026-09-24',
    '2026-09-24T14:15:16Z',
    '2026-09-24T14:15:16.123+01:00',
    '2026-13-24T14:15:16.123Z',
    `${'2'.repeat(200)}Z`,
  ])('rejects non-canonical occurredAt %j before proxying', async (occurredAt) => {
    const response = await POST(request({ ...intent, occurredAt }));
    expect(response.status).toBe(422);
    expect(operationApiRequest).not.toHaveBeenCalled();
  });
});
