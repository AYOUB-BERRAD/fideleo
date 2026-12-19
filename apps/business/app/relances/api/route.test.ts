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
const settings = {
  welcomeEnabled: true,
  rewardReadyEnabled: false,
  winbackEnabled: true,
  winbackDays: 45,
  birthdayEnabled: true,
};

describe('Business Wallet reminders proxy (FID-88)', () => {
  beforeEach(() => vi.mocked(ownerApiRequest).mockReset());

  it('reads the reminders of the business', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValue(NextResponse.json({ tenantId, settings }));
    const response = await GET(
      new Request(`http://business.test/relances/api?tenantId=${tenantId}`),
    );
    expect(vi.mocked(ownerApiRequest).mock.calls[0]?.[0]).toBe(
      `/tenants/${tenantId}/wallet-reminders`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ tenantId, settings });
  });

  it('sends only the four settings, and explains refusals in French', async () => {
    vi.mocked(ownerApiRequest).mockResolvedValueOnce(NextResponse.json({ tenantId, settings }));
    await PUT(
      new Request('http://business.test/relances/api', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId, ...settings, text: 'Promo' }),
      }),
    );
    const [path, init] = vi.mocked(ownerApiRequest).mock.calls[0]!;
    expect(path).toBe(`/tenants/${tenantId}/wallet-reminders`);
    expect(JSON.parse(String(init?.body))).toEqual(settings);

    vi.mocked(ownerApiRequest).mockResolvedValueOnce(
      NextResponse.json({ code: 'STAFF_SCOPE_REQUIRED' }, { status: 403 }),
    );
    const refused = await PUT(
      new Request('http://business.test/relances/api', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId, ...settings }),
      }),
    );
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toEqual({
      code: 'STAFF_SCOPE_REQUIRED',
      detail: 'Réservé aux accès à tous les magasins du commerce.',
    });
  });

  it('refuses malformed requests without calling the API', async () => {
    expect((await GET(new Request('http://business.test/relances/api?tenantId=x'))).status).toBe(
      422,
    );
    const response = await PUT(
      new Request('http://business.test/relances/api', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId, ...settings, winbackDays: '30' }),
      }),
    );
    expect(response.status).toBe(422);
    expect(ownerApiRequest).not.toHaveBeenCalled();
  });
});
