import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../caisses/api/owner';
import { ownerApiRequest } from '../../caisses/api/owner';
import { GET as imageGET } from '../../images-carte/[tenantId]/[version]/[file]/route';
import { GET, PUT } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));

vi.mock('../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const design = {
  cardColor: '#3B2116',
  stampColor: '#F4C98B',
  font: 'ELEGANT',
  pattern: 'ZELLIGE',
  stampIcon: 'TASSE',
};
const put = (body: unknown) =>
  PUT(
    new Request('http://business.test/ma-carte/api', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  );

describe('Business card design proxy (FID-114)', () => {
  beforeEach(() => vi.mocked(ownerApiRequest).mockReset());

  it('reads and saves the design of the business', async () => {
    vi.mocked(ownerApiRequest).mockImplementation(async () => NextResponse.json({ tenantId }));
    await GET(new Request(`http://business.test/ma-carte/api?tenantId=${tenantId}`));
    expect((await put({ tenantId, ...design })).status).toBe(200);
    const calls = vi.mocked(ownerApiRequest).mock.calls;
    expect(calls.map(([path]) => path)).toEqual([
      `/tenants/${tenantId}/wallet-card-design`,
      `/tenants/${tenantId}/wallet-card-design`,
    ]);
    expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual(design);
  });

  it('refuses a wrong request before calling the API, and explains refusals in French', async () => {
    expect((await put({ tenantId, ...design, font: 'COMIC' })).status).toBe(422);
    expect((await put({ tenantId: 'x', ...design })).status).toBe(422);
    expect(vi.mocked(ownerApiRequest)).not.toHaveBeenCalled();
    vi.mocked(ownerApiRequest).mockResolvedValue(
      NextResponse.json({ code: 'STAFF_ACCESS_DENIED' }, { status: 403 }),
    );
    const refused = await put({ tenantId, ...design });
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({
      detail: 'Réservé au propriétaire et aux managers du commerce.',
    });
  });

  it('passes the public images through, without a session', async () => {
    const params = Promise.resolve({ tenantId, version: '3', file: 'nom.png' });
    const upstream = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('png', {
        headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' },
      }),
    );
    const image = await imageGET(new Request('http://business.test/'), { params });
    expect(String(upstream.mock.calls[0]?.[0])).toMatch(
      new RegExp(`/public/wallet-card-images/${tenantId}/3/nom\\.png$`),
    );
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('cache-control')).toBe('public, max-age=300');
    upstream.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    expect((await imageGET(new Request('http://b.test/'), { params })).status).toBe(404);
    upstream.mockRejectedValueOnce(new Error('down'));
    expect((await imageGET(new Request('http://b.test/'), { params })).status).toBe(503);
    upstream.mockRestore();
  });
});
