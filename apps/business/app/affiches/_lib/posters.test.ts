import { describe, expect, it } from 'vitest';
import { loadPosterStores, posterOrigin, readPosterContexts } from './posters';

const tenantId = '22222222-2222-4222-8222-222222222222';
const store1 = '11111111-1111-4111-8111-111111111111';
const store2 = '33333333-3333-4333-8333-333333333333';

const contexts = {
  contexts: [
    {
      tenantId,
      tenantName: 'Café Atlas',
      stores: [
        { storeId: store1, storeName: 'Gueliz' },
        { storeId: store2, storeName: 'Médina' },
        { storeId: 'pas-un-uuid', storeName: 'Faux' },
      ],
    },
    // Même magasin vu par un second rôle : une seule affiche.
    { tenantId, tenantName: 'Café Atlas', stores: [{ storeId: store1, storeName: 'Gueliz' }] },
    { tenantId: 'x', tenantName: 'Ignoré', stores: [] },
  ],
};

describe('counter posters (FID-92)', () => {
  it('lists each visible store once, ignoring malformed entries', () => {
    expect(readPosterContexts(contexts)).toEqual([
      { tenantId, tenantName: 'Café Atlas', storeId: store1, storeName: 'Gueliz' },
      { tenantId, tenantName: 'Café Atlas', storeId: store2, storeName: 'Médina' },
    ]);
    expect(readPosterContexts(null)).toEqual([]);
    expect(readPosterContexts({ contexts: 'x' })).toEqual([]);
  });

  it('marks unpublished stores and reads the published benefit', async () => {
    const calls: string[] = [];
    const fetchStub = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith('/business/operation-contexts')) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
        return Response.json(contexts);
      }
      if (url.endsWith(store1))
        return Response.json({
          tenantId,
          tenantName: 'Café Atlas',
          name: 'Gueliz',
          city: 'Marrakech',
          benefits: 'Un café offert après 10 passages',
        });
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    await expect(loadPosterStores('http://api/v1', 'token', fetchStub)).resolves.toEqual([
      {
        tenantId,
        tenantName: 'Café Atlas',
        storeId: store1,
        storeName: 'Gueliz',
        published: true,
        city: 'Marrakech',
        benefits: 'Un café offert après 10 passages',
      },
      {
        tenantId,
        tenantName: 'Café Atlas',
        storeId: store2,
        storeName: 'Médina',
        published: false,
        city: null,
        benefits: null,
      },
    ]);
    expect(calls[0]).toBe('http://api/v1/business/operation-contexts');
  });

  it('fails when the staff contexts are unavailable', async () => {
    const failing = (async () => new Response(null, { status: 503 })) as typeof fetch;
    await expect(loadPosterStores('http://api/v1', 'token', failing)).rejects.toThrow('503');
  });

  it('builds links on the public origin, or on the called host', () => {
    const none = { get: () => null };
    expect(posterOrigin('https://fideleoo.ma/', none)).toBe('https://fideleoo.ma');
    const forwarded = new Headers({ 'x-forwarded-host': 'app.fideleoo.ma' });
    expect(posterOrigin('', forwarded)).toBe('https://app.fideleoo.ma');
    expect(posterOrigin(undefined, new Headers({ host: 'localhost:3000' }))).toBe(
      'http://localhost:3000',
    );
  });
});
