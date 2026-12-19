import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../caisses/api/owner';
import { ownerApiRequest } from '../../caisses/api/owner';
import { GET, POST } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));

vi.mock('../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const state = { tenantId, audience: 12, nextAllowedAt: null, items: [] };

describe('Business merchant message proxy (FID-89)', () => {
  beforeEach(() => vi.mocked(ownerApiRequest).mockReset());

  it('reads the message state of the business', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(NextResponse.json(state));
    const response = await GET(
      new Request(`http://business.test/messages/api?tenantId=${tenantId}`),
    );
    expect(vi.mocked(ownerApiRequest).mock.calls[0]?.[0]).toBe(
      `/tenants/${tenantId}/wallet-messages`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual(state);
  });

  it('sends only the title and the text, and explains refusals in French', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValueOnce(NextResponse.json(state, { status: 201 }));
    const sent = await POST(
      new Request('http://business.test/messages/api', {
        method: 'POST',
        body: JSON.stringify({ tenantId, header: 'Offre', body: 'Texte', audience: 'all' }),
      }),
    );
    expect(sent.status).toBe(201);
    expect(vi.mocked(ownerApiRequest).mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ header: 'Offre', body: 'Texte' }),
    });

    vi.mocked(ownerApiRequest).mockResolvedValueOnce(
      NextResponse.json({ code: 'WALLET_MESSAGE_TOO_SOON' }, { status: 409 }),
    );
    const refused = await POST(
      new Request('http://business.test/messages/api', {
        method: 'POST',
        body: JSON.stringify({ tenantId, header: 'Offre', body: 'Texte' }),
      }),
    );
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      code: 'WALLET_MESSAGE_TOO_SOON',
      detail: expect.stringContaining('cette semaine'),
    });

    const invalid = await POST(
      new Request('http://business.test/messages/api', {
        method: 'POST',
        body: JSON.stringify({ tenantId, header: 3, body: 'Texte' }),
      }),
    );
    expect(invalid.status).toBe(422);
    expect(vi.mocked(ownerApiRequest)).toHaveBeenCalledTimes(2);
  });
});
