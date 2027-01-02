import { buildWalletCardContent, encodeWalletCardCode } from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { PassinstanceCardProvider, type PassinstanceFetch } from './card-provider';

// Fausse clé construite à l'exécution pour ne pas déclencher le détecteur de secrets.
const apiKey = ['pi', 'test', 'FAKEKEY1234567890'].join('_');
const config = {
  apiKey,
  templateId: 'tpl_fideleo',
  apiUrl: 'https://api.passinstance.com/api/v1',
};
const code = encodeWalletCardCode(new Uint8Array(16).fill(7));
const source = {
  tenantId: '3f1d8c2a-5b6e-4f70-8a91-b2c3d4e5f607',
  walletCardId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  membershipStatus: 'ACTIVE' as const,
  cardRevoked: false,
  merchantName: 'Café Atlas',
  programName: 'Carte café',
  mode: 'VISITS' as const,
  availableUnits: 3n,
  nextReward: { name: 'Café offert', costUnits: 5n },
  holderDisplayName: null,
  brandColor: '#00838F',
  logoUrl: null,
  cardCode: code,
  storeLocations: [{ latitude: 31.63, longitude: -8.0 }],
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function recorder(responses: ({ status: number; body?: unknown } | Error)[]) {
  const calls: Call[] = [];
  const fetch: PassinstanceFetch = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    const next = responses.shift() ?? { status: 200 };
    if (next instanceof Error) throw next;
    return { status: next.status, json: async () => next.body ?? null };
  };
  return { calls, fetch };
}

describe('PassinstanceCardProvider (FID-91)', () => {
  it('creates the Apple card with its QR and returns the add-to-Wallet link', async () => {
    const { calls, fetch } = recorder([
      { status: 404 },
      {
        status: 201,
        body: {
          success: true,
          data: {
            id: 'pass_1',
            passAccessUrl: 'https://passinstance.com/d/abc123',
          },
        },
      },
    ]);
    const provider = new PassinstanceCardProvider(config, fetch);
    const content = buildWalletCardContent(source);
    await expect(provider.saveLink({ content, revision: 1n })).resolves.toEqual({
      outcome: 'READY',
      url: 'https://passinstance.com/d/abc123',
    });
    expect(calls.map((call) => call.method)).toEqual(['GET', 'POST']);
    expect(calls[1]).toMatchObject({
      url: 'https://api.passinstance.com/api/v1/passes',
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: {
        templateId: 'tpl_fideleo',
        externalId: content.cardId,
        organizationName: 'Café Atlas',
        backgroundColor: '#00838F',
        barcodeValue: code,
        barcodeAltText: code,
        locations: [{ latitude: 31.63, longitude: -8 }],
        attributes: {
          merchantName: 'Café Atlas',
          programName: 'Carte café',
          headerLabel: 'Tampons',
          headerValue: '3 / 5\u2060',
          mainLabel: 'Tampons',
          mainValue: '3\u2060',
          rewardLabel: 'Prochaine récompense',
          rewardName: 'Café offert',
          extraLabel: 'Encore',
          extraValue: '2 tampons',
          reviewUrl: '',
          reviewLabel: '',
          qrText: code,
        },
      },
    });
    // Aucune donnée de contact du client.
    expect(JSON.stringify(calls[1]?.body)).not.toMatch(/@|email|phone|téléphone/iu);
  });

  it('refuses a link outside Passinstance, an inactive card and a card without QR', async () => {
    const elsewhere = recorder([
      { status: 404 },
      { status: 201, body: { data: { passAccessUrl: 'https://evil.example/pass' } } },
    ]);
    const content = buildWalletCardContent(source);
    await expect(
      new PassinstanceCardProvider(config, elsewhere.fetch).saveLink({ content, revision: 1n }),
    ).resolves.toEqual({ outcome: 'REJECTED', code: 'PASSINSTANCE_LINK_MISSING' });

    const unused = recorder([]);
    const provider = new PassinstanceCardProvider(config, unused.fetch);
    await expect(
      provider.saveLink({
        content: buildWalletCardContent({ ...source, cardRevoked: true }),
        revision: 1n,
      }),
    ).resolves.toEqual({ outcome: 'REJECTED', code: 'WALLET_CARD_INACTIVE' });
    await expect(
      provider.saveLink({
        content: buildWalletCardContent({ ...source, cardCode: null }),
        revision: 1n,
      }),
    ).resolves.toEqual({ outcome: 'REJECTED', code: 'WALLET_CARD_CODE_MISSING' });
    expect(unused.calls).toHaveLength(0);

    const failing = recorder([new Error(`boom ${apiKey}`)]);
    await expect(
      new PassinstanceCardProvider(config, failing.fetch).saveLink({ content, revision: 1n }),
    ).resolves.toEqual({ outcome: 'REJECTED', code: 'WALLET_TRANSPORT_FAILED' });
  });

  it('reuses the card when the customer scans the poster again', async () => {
    const { calls, fetch } = recorder([
      {
        status: 200,
        body: { data: { id: 'pass_1', passAccessUrl: 'https://passinstance.com/d/abc123' } },
      },
      { status: 200, body: { data: { id: 'pass_1' } } },
    ]);
    const content = buildWalletCardContent(source);
    await expect(
      new PassinstanceCardProvider(config, fetch).saveLink({ content, revision: 1n }),
    ).resolves.toEqual({ outcome: 'READY', url: 'https://passinstance.com/d/abc123' });
    expect(calls.map((call) => call.method)).toEqual(['GET', 'PATCH']);
  });

  it('updates the existing Apple card without touching the QR or creating one', async () => {
    const { calls, fetch } = recorder([
      { status: 200, body: { data: { id: 'pass_1' } } },
      { status: 200, body: { data: { id: 'pass_1' } } },
    ]);
    const content = buildWalletCardContent({ ...source, cardCode: null, availableUnits: 5n });
    await expect(
      new PassinstanceCardProvider(config, fetch).upsert({ content, revision: 4n }),
    ).resolves.toEqual({ outcome: 'APPLIED', providerReference: content.cardId });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET https://api.passinstance.com/api/v1/passes/by-external-id/${content.cardId}`,
      'PATCH https://api.passinstance.com/api/v1/passes/pass_1',
    ]);
    // Passinstance refuse (422) les propriétés qu'il ne documente pas pour PATCH.
    expect(Object.keys(calls[1]?.body as object).sort()).toEqual([
      'attributes',
      'backgroundColor',
      'foregroundColor',
      'labelColor',
      'locations',
    ]);
    expect(calls[1]?.body).toMatchObject({
      attributes: {
        headerValue: '5 / 5\u2060',
        rewardLabel: 'Récompense prête',
        rewardName: 'Café offert',
        extraValue: '',
      },
    });

    const missing = recorder([{ status: 404 }]);
    await expect(
      new PassinstanceCardProvider(config, missing.fetch).upsert({ content, revision: 4n }),
    ).resolves.toEqual({ outcome: 'REJECTED', retryable: false, code: 'WALLET_CARD_NOT_ISSUED' });
    expect(missing.calls).toHaveLength(1);
  });

  it('sends the merchant logo, the drawn stamps and readable colours (FID-114)', () => {
    const provider = new PassinstanceCardProvider(
      config,
      recorder([]).fetch,
      'https://fideleoo.ma',
    );
    const base = `https://fideleoo.ma/images-carte/${source.tenantId}/2`;
    const light = { ...source, brandColor: '#F3E3C8', designVersion: 2 };
    expect(provider.updateBody(buildWalletCardContent(light))).toMatchObject({
      foregroundColor: '#111111',
      labelColor: '#111111',
      images: {
        logo: `${base}/nom.png`,
        icon: `${base}/pastille.png`,
        strip: `${base}/tampons-3-5.png`,
      },
      // Les tampons sont dessinés : pas de gros chiffre par-dessus.
      attributes: { headerValue: '3 / 5\u2060', mainLabel: '', mainValue: '' },
    });
    const points = buildWalletCardContent({ ...light, mode: 'POINTS' });
    expect(provider.updateBody(points)).toMatchObject({
      images: { strip: `${base}/motif.png` },
      attributes: { mainLabel: 'Points', mainValue: '3\u2060' },
    });
  });

  it('voids the Apple card of a revoked card, and ignores a card never created', async () => {
    const revoked = buildWalletCardContent({ ...source, cardRevoked: true, cardCode: null });
    const { calls, fetch } = recorder([
      { status: 200, body: { data: { id: 'pass_9' } } },
      { status: 204 },
    ]);
    await expect(
      new PassinstanceCardProvider(config, fetch).upsert({ content: revoked, revision: 5n }),
    ).resolves.toEqual({ outcome: 'APPLIED', providerReference: revoked.cardId });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET https://api.passinstance.com/api/v1/passes/by-external-id/${revoked.cardId}`,
      'POST https://api.passinstance.com/api/v1/passes/voiding/pass_9/void',
    ]);
    expect(calls[0]?.body).toBeUndefined();
    expect(calls[1]?.body).toEqual({ voided: true });

    const never = recorder([{ status: 404 }]);
    await expect(
      new PassinstanceCardProvider(config, never.fetch).upsert({ content: revoked, revision: 5n }),
    ).resolves.toMatchObject({ outcome: 'APPLIED' });
    expect(never.calls).toHaveLength(1);
  });

  it.each([
    [429, { outcome: 'REJECTED', retryable: true, code: 'PASSINSTANCE_HTTP_429' }],
    [503, { outcome: 'REJECTED', retryable: true, code: 'PASSINSTANCE_HTTP_503' }],
    [401, { outcome: 'REJECTED', retryable: false, code: 'PASSINSTANCE_HTTP_401' }],
    [422, { outcome: 'REJECTED', retryable: false, code: 'PASSINSTANCE_HTTP_422' }],
  ])('maps HTTP %i', async (status, expected) => {
    const { fetch } = recorder([{ status }]);
    await expect(
      new PassinstanceCardProvider(config, fetch).upsert({
        content: buildWalletCardContent({ ...source, cardCode: null }),
        revision: 2n,
      }),
    ).resolves.toEqual(expected);
  });

  it('reports a lost request as unknown, and leaves Apple reminders to step 2', async () => {
    const { fetch } = recorder([new Error('reset')]);
    const provider = new PassinstanceCardProvider(config, fetch);
    const content = buildWalletCardContent({ ...source, cardCode: null });
    await expect(provider.upsert({ content, revision: 2n })).resolves.toEqual({
      outcome: 'UNKNOWN',
      code: 'WALLET_TRANSPORT_FAILED',
    });
    await expect(
      provider.notify({
        content,
        message: {
          id: 'm1',
          header: 'Bonjour',
          body: 'Texte',
          displayFrom: new Date(),
          displayUntil: new Date(),
        },
      }),
    ).resolves.toEqual({
      outcome: 'REJECTED',
      retryable: false,
      code: 'WALLET_PROVIDER_NOT_SUPPORTED',
    });
  });

  it('refuses a plain http API address', () => {
    expect(
      () =>
        new PassinstanceCardProvider({ ...config, apiUrl: 'http://api.passinstance.com' }, fetch),
    ).toThrow('https');
  });
});
