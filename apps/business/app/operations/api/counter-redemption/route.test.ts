import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ProxyModule from '../proxy';
import { operationApiRequest } from '../proxy';
import { POST } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));

vi.mock('../proxy', async (importOriginal) => {
  const actual = await importOriginal<typeof ProxyModule>();
  return { ...actual, operationApiRequest: vi.fn() };
});

const input = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  storeId: '20000000-0000-4000-8000-000000000001',
  resolutionId: '50000000-0000-4000-8000-000000000001',
  withdrawalCode: '0427',
  operationKey: '40000000-0000-4000-8000-000000000001',
};

function request(body: object): Request {
  return new Request('http://business.test/operations/api/counter-redemption', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Business counter redemption proxy (FID-85)', () => {
  beforeEach(() => vi.mocked(operationApiRequest).mockReset());

  it('forwards only the card reading and the code, keyed by the operation', async () => {
    vi.mocked(operationApiRequest).mockResolvedValue(
      NextResponse.json({
        redemptionId: '70000000-0000-4000-8000-000000000001',
        rewardName: 'Café offert',
        redemptionState: 'FULFILLED',
        fulfillmentNonce: null,
        membershipId: 'hidden',
      }),
    );
    const response = await POST(request({ ...input, rewardVersionId: 'untrusted' }));
    const [path, init] = vi.mocked(operationApiRequest).mock.calls[0]!;
    expect(path).toBe(`/tenants/${input.tenantId}/stores/${input.storeId}/redemptions/counter`);
    expect(init?.headers).toEqual({
      'content-type': 'application/json',
      'idempotency-key': input.operationKey,
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      resolutionId: input.resolutionId,
      withdrawalCode: '0427',
    });
    await expect(response.json()).resolves.toEqual({
      redemptionId: '70000000-0000-4000-8000-000000000001',
      rewardName: 'Café offert',
      redemptionState: 'FULFILLED',
    });
  });

  it('refuses a malformed code without calling the API', async () => {
    for (const withdrawalCode of ['427', 'abcd', '04270']) {
      const response = await POST(request({ ...input, withdrawalCode }));
      expect(response.status).toBe(422);
    }
    expect(operationApiRequest).not.toHaveBeenCalled();
  });

  it('passes an API refusal through unchanged', async () => {
    vi.mocked(operationApiRequest).mockResolvedValue(
      NextResponse.json({ code: 'REDEMPTION_COUNTER_CODE_INVALID' }, { status: 409 }),
    );
    const response = await POST(request(input));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'REDEMPTION_COUNTER_CODE_INVALID',
    });
  });
});
