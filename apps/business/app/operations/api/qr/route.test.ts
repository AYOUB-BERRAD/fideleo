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

const scope = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  storeId: '20000000-0000-4000-8000-000000000001',
} as const;
const cardCode = `FDC1-${'A'.repeat(26)}`;

function request(token: string): Request {
  return new Request('http://business.test/operations/api/qr', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...scope, token }),
  });
}

function forwarded() {
  return vi.mocked(operationApiRequest).mock.calls.map(([path, init]) => ({
    path,
    body: JSON.parse(String(init?.body)) as unknown,
  }));
}

describe('Business QR proxy (FID-26, FID-85)', () => {
  beforeEach(() => vi.mocked(operationApiRequest).mockReset());

  it('keeps the application QR on the single-use resolution', async () => {
    vi.mocked(operationApiRequest).mockResolvedValue(NextResponse.json({}, { status: 200 }));
    await POST(request('app-qr-token'));
    expect(forwarded()).toEqual([
      { path: '/business/qr-resolutions', body: { ...scope, token: 'app-qr-token' } },
    ]);
  });

  it('reads a Wallet card code, typed loosely, as a found Membership', async () => {
    vi.mocked(operationApiRequest).mockResolvedValue(
      NextResponse.json({
        resolutionId: '50000000-0000-4000-8000-000000000001',
        membershipId: '30000000-0000-4000-8000-000000000001',
        membershipStatus: 'ACTIVE',
        expiresAt: '2026-12-16T18:00:00.000Z',
      }),
    );
    const response = await POST(request(`  ${cardCode.toLowerCase()} `));
    expect(forwarded()).toEqual([
      { path: '/business/wallet-card-resolutions', body: { ...scope, code: cardCode } },
    ]);
    await expect(response.json()).resolves.toEqual({
      resolutionId: '50000000-0000-4000-8000-000000000001',
      status: 'MEMBERSHIP_FOUND',
      membershipId: '30000000-0000-4000-8000-000000000001',
      membershipStatus: 'ACTIVE',
      expiresAt: '2026-12-16T18:00:00.000Z',
      source: 'WALLET_CARD',
    });
  });

  it('shows an unknown, revoked or foreign card like an expired QR', async () => {
    vi.mocked(operationApiRequest).mockResolvedValue(
      NextResponse.json({ code: 'WALLET_CARD_CODE_INVALID', status: 409 }, { status: 409 }),
    );
    const response = await POST(request(cardCode));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'QR_TOKEN_INVALID' });
  });
});
