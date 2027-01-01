import { createStoreRequestSchema } from '@fideleo/contracts';
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../caisses/api/owner';
import { ownerApiRequest } from '../../caisses/api/owner';
import { PATCH, POST } from './route';
import { storeCode } from './store-code';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));
vi.mock('../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const storeId = '20000000-0000-4000-8000-000000000001';
const request = (body: unknown) =>
  new Request('http://business.test/magasins/api', { method: 'POST', body: JSON.stringify(body) });
const api = vi.mocked(ownerApiRequest);

describe('Business stores proxy (FID-110)', () => {
  beforeEach(() => api.mockReset());

  it('creates a store in the Moroccan time zone with a generated code', async () => {
    api
      .mockResolvedValueOnce(NextResponse.json({ id: storeId, name: 'Guéliz', code: 'x' }))
      .mockResolvedValueOnce(NextResponse.json({ items: [], nextCursor: null }));
    const response = await POST(request({ tenantId, name: ' Guéliz ', code: 'pirate' }));
    await expect(response.json()).resolves.toEqual({
      storeId,
      storeName: 'Guéliz',
      rewardsToSet: false,
    });
    const [path, init] = api.mock.calls[0]!;
    expect(path).toBe(`/tenants/${tenantId}/stores`);
    const sent = createStoreRequestSchema.parse(JSON.parse(init!.body as string));
    expect(sent).toMatchObject({ name: 'Guéliz', timezone: 'Africa/Casablanca' });
    expect(sent.code).toMatch(/^gueliz-[0-9a-f]{8}$/u);
  });

  it('opens unlimited rewards in the new store, never the counted ones', async () => {
    const reward = (id: string, mode: string, status = 'ACTIVE') => ({
      id,
      status,
      stocks: [{ storeId: '20000000-0000-4000-8000-000000000009', mode }],
    });
    const created = () => NextResponse.json({ id: storeId, name: 'Port' });
    api
      .mockResolvedValueOnce(created())
      .mockResolvedValueOnce(
        NextResponse.json({
          items: [reward('r1', 'UNLIMITED'), reward('r2', 'UNLIMITED', 'ARCHIVED')],
          nextCursor: 'suite',
        }),
      )
      .mockResolvedValueOnce(NextResponse.json({}))
      .mockResolvedValueOnce(
        NextResponse.json({ items: [reward('r3', 'BOUNDED')], nextCursor: null }),
      );
    const response = await POST(request({ tenantId, name: 'Port' }));
    await expect(response.json()).resolves.toMatchObject({ storeId, rewardsToSet: true });
    expect(api).toHaveBeenCalledTimes(4);
    expect(api.mock.calls[2]).toMatchObject([
      `/business/rewards/r1/stores/${storeId}/stock`,
      { method: 'PUT', headers: { 'x-tenant-id': tenantId, 'if-match': '"stock-0"' } },
    ]);
    expect(api.mock.calls[3]![0]).toContain('cursor=suite');

    api.mockReset();
    api.mockResolvedValueOnce(created()).mockRejectedValueOnce(new Error('réseau'));
    const degraded = await POST(request({ tenantId, name: 'Port' }));
    expect(degraded.status).toBe(200);
    await expect(degraded.json()).resolves.toMatchObject({ rewardsToSet: true });
  });

  it('renames at the version just read and explains refusals', async () => {
    api
      .mockResolvedValueOnce(NextResponse.json({ id: storeId }, { headers: { etag: '"7"' } }))
      .mockResolvedValueOnce(
        NextResponse.json({ code: 'STORE_VERSION_CONFLICT' }, { status: 412 }),
      );
    const response = await PATCH(request({ tenantId, storeId, name: 'Port' }));
    expect(response.status).toBe(412);
    await expect(response.json()).resolves.toMatchObject({
      detail: 'Ce magasin vient d’être modifié ailleurs. Réessayez.',
    });
    expect(api.mock.calls[1]![1]).toMatchObject({
      method: 'PATCH',
      headers: { 'if-match': '"7"' },
      body: JSON.stringify({ name: 'Port' }),
    });
  });

  it('rejects an empty or too long name without calling the API', async () => {
    for (const name of ['', '   ', 'x'.repeat(121), 4])
      expect((await POST(request({ tenantId, name }))).status).toBe(422);
    expect((await PATCH(request({ tenantId, storeId: 'x', name: 'Port' }))).status).toBe(422);
    expect(api).not.toHaveBeenCalled();
  });

  it('builds a valid code for any name, Arabic included', () => {
    for (const name of ['متجر المعاريف', '---', 'Un nom de magasin vraiment très très long', 'A'])
      expect(storeCode(name)).toMatch(/^(?=.{2,32}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u);
    expect(storeCode('Port')).not.toBe(storeCode('Port'));
  });
});
