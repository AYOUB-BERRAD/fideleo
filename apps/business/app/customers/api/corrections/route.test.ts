import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../../caisses/api/owner';
import { ownerApiRequest } from '../../../caisses/api/owner';
import { GET, POST } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));
vi.mock('../../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const membershipId = '20000000-0000-4000-8000-000000000001';
const activityId = '30000000-0000-4000-8000-00000000000A';
const url = 'http://business.test/customers/api/corrections';
const post = (body: object) =>
  POST(new Request(url, { method: 'POST', body: JSON.stringify(body) }));

describe('Business visit correction proxy (FID-104)', () => {
  beforeEach(() => {
    vi.mocked(ownerApiRequest)
      .mockReset()
      .mockImplementation(async () => NextResponse.json({ items: [] }));
  });

  it('lists the latest gains of one membership in its tenant', async () => {
    await GET(new Request(`${url}?tenantId=${tenantId}&membershipId=${membershipId}`));
    expect(ownerApiRequest).toHaveBeenCalledWith(
      `/business/memberships/${membershipId}/activities`,
      { headers: { 'x-tenant-id': tenantId } },
    );
  });

  it('uses one durable source per gain so a repeated cancellation cannot debit twice', async () => {
    const body = { tenantId, activityId, quantity: '1', reason: ' Mauvais client ' };
    await post(body);
    await post({ ...body, kind: 'RETURN', sourceRef: 'autre' });
    const sent = vi
      .mocked(ownerApiRequest)
      .mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
    expect(sent[0]).toEqual({
      activityId,
      kind: 'CORRECTION',
      sourceRef: `business-correction:${activityId.toLowerCase()}`,
      quantity: '1',
      reason: 'Mauvais client',
    });
    expect(sent[1]).toEqual(sent[0]);
  });

  it('refuses an incomplete request without calling the API', async () => {
    const body = { tenantId, activityId, quantity: '1', reason: 'Mauvais client' };
    for (const wrong of [
      { ...body, tenantId: 'x' },
      { ...body, activityId: '../x' },
      { ...body, quantity: '0' },
      { ...body, quantity: 1 },
      { ...body, reason: '  ' },
      { ...body, reason: 'a'.repeat(501) },
    ])
      expect((await post(wrong)).status).toBe(422);
    expect((await GET(new Request(url))).status).toBe(422);
    expect(ownerApiRequest).not.toHaveBeenCalled();
  });
});
