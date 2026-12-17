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
const storePath = `/tenants/${tenantId}/stores/${storeId}`;

function put(body: object): Request {
  return new Request('http://business.test/avis-google/api', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function store(googleReviewUrl: string | null, version = '3'): NextResponse {
  return NextResponse.json(
    { id: storeId, name: 'Centre', googleReviewUrl, version },
    { headers: { etag: `"${version}"` } },
  );
}

describe('Business Google review link proxy (FID-86)', () => {
  beforeEach(() => vi.mocked(ownerApiRequest).mockReset());

  it('reads only the review link of the store', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(store('https://g.page/r/abc/review'));
    const response = await GET(
      new Request(`http://business.test/avis-google/api?tenantId=${tenantId}&storeId=${storeId}`),
    );
    expect(vi.mocked(ownerApiRequest).mock.calls[0]?.[0]).toBe(storePath);
    await expect(response.json()).resolves.toEqual({
      googleReviewUrl: 'https://g.page/r/abc/review',
    });
  });

  it('patches only the link, at the current version', async () => {
    vi.mocked(ownerApiRequest)
      .mockResolvedValueOnce(store(null))
      .mockResolvedValueOnce(store('https://g.page/r/abc/review', '4'));
    const response = await PUT(
      put({ tenantId, storeId, googleReviewUrl: ' https://g.page/r/abc/review ', name: 'x' }),
    );
    const [path, init] = vi.mocked(ownerApiRequest).mock.calls[1]!;
    expect(path).toBe(storePath);
    expect(init).toMatchObject({
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': '"3"' },
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      googleReviewUrl: 'https://g.page/r/abc/review',
    });
    await expect(response.json()).resolves.toEqual({
      googleReviewUrl: 'https://g.page/r/abc/review',
    });
  });

  it('removes an empty link and explains a refused one in French', async () => {
    vi.mocked(ownerApiRequest)
      .mockResolvedValueOnce(store('https://g.page/r/abc/review'))
      .mockResolvedValueOnce(store(null, '4'));
    await PUT(put({ tenantId, storeId, googleReviewUrl: '  ' }));
    expect(JSON.parse(String(vi.mocked(ownerApiRequest).mock.calls[1]?.[1]?.body))).toEqual({
      googleReviewUrl: null,
    });

    vi.mocked(ownerApiRequest)
      .mockReset()
      .mockResolvedValueOnce(store(null))
      .mockResolvedValueOnce(
        NextResponse.json({ code: 'STORE_INVALID', detail: 'internal' }, { status: 422 }),
      );
    const refused = await PUT(put({ tenantId, storeId, googleReviewUrl: 'https://evil.test' }));
    expect(refused.status).toBe(422);
    await expect(refused.json()).resolves.toMatchObject({
      code: 'STORE_INVALID',
      detail: expect.stringContaining('lien Google'),
    });

    vi.mocked(ownerApiRequest).mockReset();
    expect((await PUT(put({ tenantId: 'x', storeId, googleReviewUrl: null }))).status).toBe(422);
    expect(ownerApiRequest).not.toHaveBeenCalled();
  });
});
