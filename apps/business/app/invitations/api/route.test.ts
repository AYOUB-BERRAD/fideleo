import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as OwnerModule from '../../caisses/api/owner';
import { ownerApiRequest } from '../../caisses/api/owner';
import { DELETE, GET, PATCH, POST } from './route';

vi.mock('@workos-inc/authkit-nextjs', () => ({ withAuth: vi.fn() }));
vi.mock('../../caisses/api/owner', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerModule>();
  return { ...actual, ownerApiRequest: vi.fn() };
});

const tenantId = '10000000-0000-4000-8000-000000000001';
const contactId = '20000000-0000-4000-8000-000000000001';
const base = `/tenants/${tenantId}/customer-contacts`;
const call = (method: string, body: unknown) =>
  new Request('http://business.test/invitations/api', { method, body: JSON.stringify(body) });

describe('Business invitations proxy (FID-107)', () => {
  const api = vi.mocked(ownerApiRequest);
  beforeEach(() => {
    api.mockReset();
    api.mockImplementation(async () => NextResponse.json({ ok: true }));
  });

  it('imports only with the attestation ticked', async () => {
    const contacts = [{ name: 'Nadia', phone: '+212612345678' }];
    expect((await POST(call('POST', { tenantId, contacts }))).status).toBe(422);
    expect(api).not.toHaveBeenCalled();
    await POST(call('POST', { tenantId, contacts, attestation: true }));
    expect(api).toHaveBeenCalledWith(
      `${base}/imports`,
      expect.objectContaining({
        body: JSON.stringify({ attestationVersion: 'customer-import-v1', contacts }),
      }),
    );
  });

  it('reads one status and updates one contact', async () => {
    const url = `http://business.test/invitations/api?tenantId=${tenantId}`;
    await GET(new Request(`${url}&status=PENDING&cursor=12`));
    expect(api).toHaveBeenLastCalledWith(`${base}?status=PENDING&cursor=12`);
    expect((await GET(new Request(`${url}&status=ALL`))).status).toBe(422);
    await PATCH(call('PATCH', { tenantId, contactId, status: 'INVITED' }));
    expect(api).toHaveBeenLastCalledWith(
      `${base}/${contactId}`,
      expect.objectContaining({ method: 'PATCH', body: '{"status":"INVITED"}' }),
    );
  });

  it('never clears the whole list by accident', async () => {
    expect((await DELETE(call('DELETE', { tenantId }))).status).toBe(422);
    expect((await DELETE(call('DELETE', { tenantId, contactId: 'x', all: true }))).status).toBe(
      422,
    );
    expect(api).not.toHaveBeenCalled();
    api.mockImplementation(async () => new NextResponse(null, { status: 204 }));
    expect((await DELETE(call('DELETE', { tenantId, contactId }))).status).toBe(200);
    expect(api).toHaveBeenLastCalledWith(`${base}/${contactId}`, { method: 'DELETE' });
    await DELETE(call('DELETE', { tenantId, all: true }));
    expect(api).toHaveBeenLastCalledWith(base, { method: 'DELETE' });
  });

  it('explains refusals in French', async () => {
    api.mockImplementation(async () =>
      NextResponse.json({ code: 'CUSTOMER_IMPORT_DISABLED' }, { status: 409 }),
    );
    const refused = await PATCH(call('PATCH', { tenantId, contactId, status: 'INVITED' }));
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      detail: expect.stringContaining('pas encore ouverts'),
    });
  });
});
