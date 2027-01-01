import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../caisses/api/owner';
import { ownerApiRequest } from '../../caisses/api/owner';
import { GET as GET_ANALYTICS } from './analytics/route';
import { GET } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));
vi.mock('../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const storeId = '20000000-0000-4000-8000-000000000001';

describe('Business results proxy (FID-87)', () => {
  beforeEach(() => vi.mocked(ownerApiRequest).mockReset());

  it('forwards only the tenant, the period and the store', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(NextResponse.json({ visits: 1 }));
    await GET(
      new Request(
        `http://business.test/resultats/api?tenantId=${tenantId}&storeId=${storeId}&from=2026-12-01&to=2026-12-17&extra=x`,
      ),
    );
    expect(vi.mocked(ownerApiRequest).mock.calls[0]?.[0]).toBe(
      `/tenants/${tenantId}/results?from=2026-12-01&to=2026-12-17&storeId=${storeId}`,
    );
  });

  it('forwards the analytics read to its own resource (FID-61)', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(NextResponse.json({ stores: [] }));
    await GET_ANALYTICS(
      new Request(
        `http://business.test/resultats/api/analytics?tenantId=${tenantId}&from=2026-12-01&to=2026-12-17`,
      ),
    );
    expect(vi.mocked(ownerApiRequest).mock.calls[0]?.[0]).toBe(
      `/tenants/${tenantId}/results/analytics?from=2026-12-01&to=2026-12-17`,
    );
  });

  it('rejects malformed input without calling the API', async () => {
    for (const query of [
      `tenantId=x&from=2026-12-01&to=2026-12-17`,
      `tenantId=${tenantId}&from=hier&to=2026-12-17`,
      `tenantId=${tenantId}&storeId=x&from=2026-12-01&to=2026-12-17`,
    ])
      expect((await GET(new Request(`http://business.test/resultats/api?${query}`))).status).toBe(
        422,
      );
    expect(ownerApiRequest).not.toHaveBeenCalled();
  });
});
