import { beforeEach, describe, expect, it, vi } from 'vitest';

const signupApi = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ signupApi }));
const { isCardOnline, putCardOnline } = await import('./flow');

const tenantId = '22222222-2222-4222-8222-222222222222';
const storeId = '11111111-1111-4111-8111-111111111111';
const form = { city: 'Casablanca', address: '12 rue du Parc', category: 'FOOD' as const };
const answer = (body: unknown, status = 200) => ({
  status,
  ok: status < 300,
  body,
  etag: '"1"',
});
const onboarding = {
  id: 'o',
  status: 'COMPLETED',
  resources: { storeId },
  draft: { program: { mode: 'VISITS' }, reward: { costUnits: '5', name: 'Un café offert' } },
};
const directory = (published: boolean, version = 0) => ({
  published,
  version,
  stores: [{ id: storeId, name: 'Atlas', status: 'ACTIVE', version: 0, publication: null }],
});

describe('card publication at the end of the sign-up (FID-98)', () => {
  beforeEach(() => signupApi.mockReset());

  it('publishes the store, then the merchant, with the versions just read', async () => {
    signupApi
      .mockResolvedValueOnce(answer(onboarding))
      .mockResolvedValueOnce(answer(directory(false, 3)))
      .mockResolvedValue(answer({}));
    await putCardOnline(tenantId, form);
    expect(signupApi.mock.calls.slice(2)).toEqual([
      [
        `/tenants/${tenantId}/directory/stores/${storeId}`,
        {
          method: 'PUT',
          tenantId,
          body: {
            version: 0,
            publication: {
              ...form,
              published: true,
              benefits: '5 passages = Un café offert',
              latitude: null,
              longitude: null,
              visibility: 'ALWAYS',
            },
          },
        },
      ],
      [
        `/tenants/${tenantId}/directory`,
        { method: 'PUT', tenantId, body: { version: 3, published: true } },
      ],
    ]);
  });

  it('is online only when both the merchant and the store are published', async () => {
    signupApi.mockResolvedValueOnce(answer(directory(true)));
    await expect(isCardOnline(tenantId, storeId)).resolves.toBe(false);
  });

  it('stops before the merchant when the store is refused', async () => {
    signupApi
      .mockResolvedValueOnce(answer(onboarding))
      .mockResolvedValueOnce(answer(directory(false)))
      .mockResolvedValueOnce(answer({}, 409));
    await expect(putCardOnline(tenantId, form)).rejects.toMatchObject({ status: 409 });
    expect(signupApi).toHaveBeenCalledTimes(3);
  });
});
