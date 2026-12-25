import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../caisses/api/owner';
import { ownerApiRequest } from '../../caisses/api/owner';
import { GET, PUT } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));

vi.mock('../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const storeId = '20000000-0000-4000-8000-000000000001';
const hours = {
  monday: [{ opensAt: '08:00', closesAt: '20:00' }],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

const store = (version: string) =>
  NextResponse.json({ id: storeId, name: 'Centre', hours }, { headers: { etag: `"${version}"` } });

const put = (body: object) =>
  PUT(
    new Request('http://business.test/horaires/api', { method: 'PUT', body: JSON.stringify(body) }),
  );

describe('Business store hours proxy (FID-99)', () => {
  beforeEach(() => vi.mocked(ownerApiRequest).mockReset());

  it('reads the hours with the version to send back', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(store('3'));
    const response = await GET(
      new Request(`http://business.test/horaires/api?tenantId=${tenantId}&storeId=${storeId}`),
    );
    await expect(response.json()).resolves.toEqual({ hours, version: '"3"' });
  });

  it('patches only the hours, at the version shown on screen', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(store('4'));
    const response = await put({ tenantId, storeId, hours, version: '"3"', name: 'x' });
    expect(response.status).toBe(200);
    const [path, init] = vi.mocked(ownerApiRequest).mock.calls[0]!;
    expect(path).toBe(`/tenants/${tenantId}/stores/${storeId}`);
    expect(init).toMatchObject({ method: 'PATCH', headers: { 'if-match': '"3"' } });
    expect(JSON.parse(String(init?.body))).toEqual({ hours });
  });

  it('refuses invalid hours without calling the API and explains a conflict', async () => {
    const reversed = { ...hours, monday: [{ opensAt: '20:00', closesAt: '08:00' }] };
    expect((await put({ tenantId, storeId, hours: reversed, version: '"3"' })).status).toBe(422);
    expect((await put({ tenantId, storeId, hours, version: '*' })).status).toBe(422);
    expect(ownerApiRequest).not.toHaveBeenCalled();

    vi.mocked(ownerApiRequest).mockResolvedValue(
      NextResponse.json({ code: 'STORE_VERSION_CONFLICT' }, { status: 412 }),
    );
    const conflict = await put({ tenantId, storeId, hours, version: '"2"' });
    expect(conflict.status).toBe(412);
    await expect(conflict.json()).resolves.toMatchObject({
      detail: expect.stringContaining('modifiés ailleurs'),
    });
  });
});
