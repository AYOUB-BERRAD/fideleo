import { createVerify, generateKeyPairSync } from 'node:crypto';
import { buildWalletCardContent, encodeWalletCardCode } from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import {
  GoogleWalletCardProvider,
  googleWalletSaveUrl,
  type GoogleWalletTransport,
} from './card-provider';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = {
  issuerId: '3388000000012345678',
  serviceAccountEmail: 'wallet@fideleo-test.iam.gserviceaccount.com',
  privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  origins: ['https://fideleoo.ma'],
  defaultLogoUrl: 'https://fideleoo.ma/logo-carte.png',
};
const content = buildWalletCardContent({
  tenantId: '3f1d8c2a-5b6e-4f70-8a91-b2c3d4e5f607',
  walletCardId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  membershipStatus: 'ACTIVE',
  cardRevoked: false,
  merchantName: 'Café Atlas',
  programName: 'Carte café',
  mode: 'VISITS',
  availableUnits: 3n,
  nextReward: { name: 'Café offert', costUnits: 5n },
  holderDisplayName: null,
  brandColor: '#58BAF9',
  logoUrl: null,
  cardCode: encodeWalletCardCode(new Uint8Array(16).fill(7)),
});
const now = () => new Date('2026-12-10T12:00:00Z');

function decode(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>;
}

class RecordingTransport implements GoogleWalletTransport {
  readonly calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  constructor(private readonly statuses: (number | Error)[]) {}
  async request(method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>) {
    this.calls.push({ method, path, body });
    const next = this.statuses.shift() ?? 200;
    if (next instanceof Error) throw next;
    return { status: next };
  }
}

describe('GoogleWalletCardProvider', () => {
  it('signs a verifiable savetowallet JWT holding only card content', async () => {
    const provider = new GoogleWalletCardProvider(config, null, now);
    const result = await provider.saveLink({ content, revision: 1n });
    expect(result.outcome).toBe('READY');
    if (result.outcome !== 'READY') return;
    expect(result.url.startsWith(googleWalletSaveUrl)).toBe(true);

    const jwt = result.url.slice(googleWalletSaveUrl.length);
    const [header, claims, signature] = jwt.split('.');
    expect(decode(header!)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(
      createVerify('RSA-SHA256')
        .update(`${header}.${claims}`)
        .verify(publicKey, Buffer.from(signature!, 'base64url')),
    ).toBe(true);

    const decoded = decode(claims!);
    expect(decoded).toMatchObject({
      iss: config.serviceAccountEmail,
      aud: 'google',
      typ: 'savetowallet',
      iat: 1_796_904_000,
      origins: ['https://fideleoo.ma'],
    });
    const payload = decoded.payload as {
      loyaltyClasses: Record<string, unknown>[];
      loyaltyObjects: Record<string, unknown>[];
    };
    expect(payload.loyaltyClasses[0]).toMatchObject({
      id: `${config.issuerId}.tenant-${content.tenantId}`,
      issuerName: 'Café Atlas',
      hexBackgroundColor: '#58BAF9',
      countryCode: 'MA',
      // Obligatoire chez Google, même pour un commerce sans logo (FID-98).
      programLogo: { sourceUri: { uri: 'https://fideleoo.ma/logo-carte.png' } },
    });
    expect(payload.loyaltyObjects[0]).toMatchObject({
      id: `${config.issuerId}.${content.cardId}`,
      state: 'ACTIVE',
      loyaltyPoints: { label: 'Tampons', balance: { string: '3 / 5' } },
      barcode: { type: 'QR_CODE', value: content.barcode!.value },
      textModulesData: [
        { id: 'reward', header: 'Prochaine récompense', body: 'Café offert' },
        { id: 'extra', header: 'Encore', body: '2 tampons' },
      ],
    });
    // Traduction arabe (FID-90) : Google choisit selon la langue du téléphone.
    expect(payload.loyaltyObjects[0]).toMatchObject({
      loyaltyPoints: {
        localizedLabel: {
          defaultValue: { language: 'fr', value: 'Tampons' },
          translatedValues: [
            { language: 'ar', value: 'الطوابع' },
            { language: 'ar-MA', value: 'الطوابع' },
          ],
        },
      },
      textModulesData: [
        {
          localizedHeader: {
            translatedValues: [
              { language: 'ar', value: 'المكافأة القادمة' },
              { language: 'ar-MA', value: 'الكادو الجاي' },
            ],
          },
        },
        {
          localizedHeader: {
            translatedValues: [
              { language: 'ar', value: 'المتبقي' },
              { language: 'ar-MA', value: 'باقي ليك' },
            ],
          },
          localizedBody: {
            translatedValues: [
              { language: 'ar', value: '2' },
              { language: 'ar-MA', value: '2' },
            ],
          },
        },
      ],
    });
    expect(JSON.stringify(decoded)).not.toContain('accountName');
    expect(payload.loyaltyObjects[0]?.merchantLocations).toEqual([]);
    expect(payload.loyaltyObjects[0]?.linksModuleData).toEqual({ uris: [] });
  });

  it('creates the card at Google first and signs a short link (FID-98)', async () => {
    const claimsOf = (url: string) =>
      decode(url.slice(googleWalletSaveUrl.length).split('.')[1]!).payload;
    const link = async (statuses: (number | Error)[]) => {
      const transport = new RecordingTransport(statuses);
      const result = await new GoogleWalletCardProvider(config, transport, now).saveLink({
        content,
        revision: 1n,
      });
      if (result.outcome !== 'READY') throw new Error(result.code);
      return { url: result.url, paths: transport.calls.map(({ path }) => path) };
    };
    for (const statuses of [
      [200, 200],
      [409, 200, 409],
    ]) {
      const { url, paths } = await link([...statuses]);
      // Classe déjà chez Google (409) : le nom, la couleur et le logo y sont remis à jour.
      expect(paths).toEqual([
        '/walletobjects/v1/loyaltyClass',
        ...(statuses[0] === 409
          ? [`/walletobjects/v1/loyaltyClass/${config.issuerId}.tenant-${content.tenantId}`]
          : []),
        '/walletobjects/v1/loyaltyObject',
      ]);
      expect(url.length).toBeLessThan(1_800);
      expect(claimsOf(url)).toEqual({
        loyaltyObjects: [
          {
            id: `${config.issuerId}.${content.cardId}`,
            classId: `${config.issuerId}.tenant-${content.tenantId}`,
          },
        ],
      });
    }
    // Google en panne ou refus : le lien complet signé localement reste émis.
    for (const statuses of [[503], [200, 400], [new Error('socket hang up')]])
      expect(claimsOf((await link(statuses)).url)).toHaveProperty('loyaltyClasses');
  });

  it('puts the neutral Google review link on the object and clears it when gone (FID-86)', async () => {
    const reviewed = buildWalletCardContent({
      tenantId: content.tenantId,
      walletCardId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      membershipStatus: 'ACTIVE',
      cardRevoked: false,
      merchantName: 'Café Atlas',
      programName: 'Carte café',
      mode: 'VISITS',
      availableUnits: 1n,
      nextReward: null,
      holderDisplayName: null,
      brandColor: '#00838F',
      logoUrl: null,
      cardCode: null,
      googleReviewUrl: 'https://g.page/r/CabcDEF123/review',
    });
    const provider = new GoogleWalletCardProvider(config);
    expect(provider.loyaltyObject(reviewed).linksModuleData).toEqual({
      uris: [
        {
          id: 'google_review',
          uri: 'https://g.page/r/CabcDEF123/review',
          description: 'Donner votre avis sur Google',
          localizedDescription: {
            defaultValue: { language: 'fr', value: 'Donner votre avis sur Google' },
            translatedValues: [
              { language: 'ar', value: 'شارك رأيك على Google' },
              { language: 'ar-MA', value: 'عطينا رأيك على Google' },
            ],
          },
        },
      ],
    });
    // Aucun texte de contrepartie : la demande reste neutre (RG-13).
    expect(JSON.stringify(provider.loyaltyObject(reviewed).linksModuleData)).not.toMatch(
      /offert|bonus|points?\b|récompense/iu,
    );
    expect(provider.loyaltyClass(reviewed)).not.toHaveProperty('linksModuleData');
    const transport = new RecordingTransport([200]);
    await new GoogleWalletCardProvider(config, transport).upsert({
      content: { ...reviewed, reviewLink: null },
      revision: 4n,
    });
    expect(transport.calls[1]?.body.linksModuleData).toEqual({ uris: [] });
  });

  it('puts store locations on the object for nearby notifications', async () => {
    const located = buildWalletCardContent({
      tenantId: content.tenantId,
      walletCardId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      membershipStatus: 'ACTIVE',
      cardRevoked: false,
      merchantName: 'Café Atlas',
      programName: 'Carte café',
      mode: 'VISITS',
      availableUnits: 3n,
      nextReward: null,
      holderDisplayName: null,
      brandColor: '#00838F',
      logoUrl: null,
      cardCode: null,
      storeLocations: [{ latitude: 31.5085, longitude: -9.7595 }],
    });
    const transport = new RecordingTransport([200]);
    await new GoogleWalletCardProvider(config, transport).upsert({
      content: located,
      revision: 3n,
    });
    expect(transport.calls[1]?.body.merchantLocations).toEqual([
      { latitude: 31.5085, longitude: -9.7595 },
    ]);
    // Code de retrait affiché seulement quand la récompense est disponible (FID-85).
    const ready = buildWalletCardContent({
      tenantId: content.tenantId,
      walletCardId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      membershipStatus: 'ACTIVE',
      cardRevoked: false,
      merchantName: 'Café Atlas',
      programName: 'Carte café',
      mode: 'VISITS',
      availableUnits: 5n,
      nextReward: { name: 'Café offert', costUnits: 5n },
      holderDisplayName: null,
      brandColor: '#00838F',
      logoUrl: null,
      cardCode: null,
      withdrawalCode: '0427',
    });
    expect(
      new GoogleWalletCardProvider(config).loyaltyObject(ready).textModulesData,
    ).toContainEqual({
      id: 'extra',
      header: 'Code de retrait',
      localizedHeader: {
        defaultValue: { language: 'fr', value: 'Code de retrait' },
        translatedValues: [
          { language: 'ar', value: 'رمز الاستلام' },
          { language: 'ar-MA', value: 'كود الكادو' },
        ],
      },
      body: '0427',
      localizedBody: {
        defaultValue: { language: 'fr', value: '0427' },
        translatedValues: [
          { language: 'ar', value: '0427' },
          { language: 'ar-MA', value: '0427' },
        ],
      },
    });
    // Jamais de position sur la classe : elle n'est pas renvoyée aux mises à jour.
    expect(new GoogleWalletCardProvider(config).loyaltyClass(located)).not.toHaveProperty(
      'merchantLocations',
    );
  });

  it('refuses a save link for an inactive card or a broken key without leaking it', async () => {
    const inactive = { ...content, state: 'INACTIVE' as const };
    await expect(
      new GoogleWalletCardProvider(config, null, now).saveLink({ content: inactive, revision: 1n }),
    ).resolves.toEqual({ outcome: 'REJECTED', code: 'WALLET_CARD_INACTIVE' });
    await expect(
      new GoogleWalletCardProvider({ ...config, privateKeyPem: 'nope' }, null, now).saveLink({
        content,
        revision: 1n,
      }),
    ).resolves.toEqual({ outcome: 'REJECTED', code: 'WALLET_SIGNING_FAILED' });
  });

  it('rejects invalid configuration', () => {
    expect(() => new GoogleWalletCardProvider({ ...config, issuerId: 'abc' })).toThrow();
    expect(() => new GoogleWalletCardProvider({ ...config, origins: ['http://x.test'] })).toThrow();
  });

  it('fails closed without a transport', async () => {
    await expect(
      new GoogleWalletCardProvider(config).upsert({ content, revision: 1n }),
    ).resolves.toMatchObject({ outcome: 'REJECTED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' });
  });

  it('patches an existing card', async () => {
    const transport = new RecordingTransport([200]);
    const result = await new GoogleWalletCardProvider(config, transport).upsert({
      content,
      revision: 2n,
    });
    expect(result).toEqual({
      outcome: 'APPLIED',
      providerReference: `${config.issuerId}.${content.cardId}`,
    });
    expect(transport.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `PATCH /walletobjects/v1/loyaltyClass/${config.issuerId}.tenant-${content.tenantId}`,
      `PATCH /walletobjects/v1/loyaltyObject/${config.issuerId}.${content.cardId}`,
    ]);
  });

  it('creates class and object when the card does not exist yet, tolerating an existing class', async () => {
    const transport = new RecordingTransport([404, 404, 409, 200]);
    await expect(
      new GoogleWalletCardProvider(config, transport).upsert({ content, revision: 1n }),
    ).resolves.toMatchObject({ outcome: 'APPLIED' });
    expect(transport.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `PATCH /walletobjects/v1/loyaltyClass/${config.issuerId}.tenant-${content.tenantId}`,
      `PATCH /walletobjects/v1/loyaltyObject/${config.issuerId}.${content.cardId}`,
      'POST /walletobjects/v1/loyaltyClass',
      'POST /walletobjects/v1/loyaltyObject',
    ]);
  });

  it.each([
    [[429], { outcome: 'REJECTED', retryable: true, code: 'GOOGLE_WALLET_HTTP_429' }],
    [[503], { outcome: 'REJECTED', retryable: true, code: 'GOOGLE_WALLET_HTTP_503' }],
    [[200, 400], { outcome: 'REJECTED', retryable: false, code: 'GOOGLE_WALLET_HTTP_400' }],
    [[404, 404, 403], { outcome: 'REJECTED', retryable: false, code: 'GOOGLE_WALLET_HTTP_403' }],
    [[new Error('socket hang up')], { outcome: 'UNKNOWN', code: 'WALLET_TRANSPORT_FAILED' }],
  ] as const)('maps provider responses %#', async (statuses, expected) => {
    const transport = new RecordingTransport([...statuses]);
    await expect(
      new GoogleWalletCardProvider(config, transport).upsert({ content, revision: 1n }),
    ).resolves.toEqual(expected);
  });

  it('re-applies the content when the object appeared between the 404 and the insert', async () => {
    const transport = new RecordingTransport([404, 404, 200, 409, 200]);
    await expect(
      new GoogleWalletCardProvider(config, transport).upsert({ content, revision: 1n }),
    ).resolves.toMatchObject({ outcome: 'APPLIED' });
    expect(transport.calls.map((call) => call.method)).toEqual([
      'PATCH',
      'PATCH',
      'POST',
      'POST',
      'PATCH',
    ]);
    expect(transport.calls[4]!.body).toMatchObject({ state: 'ACTIVE' });

    const failing = new RecordingTransport([404, 404, 200, 409, 503]);
    await expect(
      new GoogleWalletCardProvider(config, failing).upsert({ content, revision: 1n }),
    ).resolves.toMatchObject({ outcome: 'REJECTED', retryable: true });
  });

  it('refuses an older revision instead of overwriting newer card state', async () => {
    const transport = new RecordingTransport([200, 200, 200]);
    const provider = new GoogleWalletCardProvider(config, transport);
    const inactive = { ...content, state: 'INACTIVE' as const };
    await expect(provider.upsert({ content: inactive, revision: 2n })).resolves.toMatchObject({
      outcome: 'APPLIED',
    });
    await expect(provider.upsert({ content, revision: 1n })).resolves.toEqual({
      outcome: 'REJECTED',
      retryable: false,
      code: 'WALLET_CARD_STALE_REVISION',
    });
    await expect(provider.upsert({ content: inactive, revision: 2n })).resolves.toMatchObject({
      outcome: 'APPLIED',
    });
    // La classe n'est envoyée qu'une fois tant qu'elle ne change pas.
    expect(transport.calls).toHaveLength(3);
    expect(transport.calls.slice(1).every((call) => call.body.state === 'INACTIVE')).toBe(true);
  });

  it('updates without touching the QR and never creates a card without QR', async () => {
    const update = { ...content, barcode: null };
    const provider = new GoogleWalletCardProvider(config);
    expect(provider.loyaltyObject(update)).not.toHaveProperty('barcode');
    await expect(provider.saveLink({ content: update, revision: 1n })).resolves.toEqual({
      outcome: 'REJECTED',
      code: 'WALLET_CARD_CODE_REQUIRED',
    });

    const patched = new RecordingTransport([200]);
    await expect(
      new GoogleWalletCardProvider(config, patched).upsert({ content: update, revision: 1n }),
    ).resolves.toMatchObject({ outcome: 'APPLIED' });
    expect(patched.calls[1]!.body).not.toHaveProperty('barcode');

    const missing = new RecordingTransport([404, 404]);
    await expect(
      new GoogleWalletCardProvider(config, missing).upsert({ content: update, revision: 1n }),
    ).resolves.toEqual({ outcome: 'REJECTED', retryable: true, code: 'WALLET_CARD_NOT_SAVED_YET' });
    expect(missing.calls).toHaveLength(2);
  });

  it('shows the drawn stamps and the merchant logo when images are reachable (FID-114)', async () => {
    const provider = new GoogleWalletCardProvider({
      ...config,
      imageOrigin: 'https://fideleoo.ma',
    });
    const designed = { ...content, designVersion: 3 };
    const base = `https://fideleoo.ma/images-carte/${content.tenantId}/3`;
    expect(provider.loyaltyClass(designed)).toMatchObject({
      programLogo: { sourceUri: { uri: `${base}/pastille.png` } },
    });
    expect(provider.loyaltyObject(designed)).toMatchObject({
      heroImage: { sourceUri: { uri: `${base}/tampons-large-3-5.png` } },
    });
    expect(provider.loyaltyObject({ ...designed, mode: 'POINTS', stamps: null })).toMatchObject({
      heroImage: { sourceUri: { uri: `${base}/motif-large.png` } },
      loyaltyPoints: { balance: { string: '3' } },
    });
  });

  it('resends the class only when the design changes, and never blocks the balance (FID-114)', async () => {
    const transport = new RecordingTransport([200, 200, 200, 400, 200]);
    const provider = new GoogleWalletCardProvider(config, transport);
    await provider.upsert({ content, revision: 1n });
    await provider.upsert({ content, revision: 2n });
    await expect(
      provider.upsert({ content: { ...content, brandColor: '#3B2116' }, revision: 3n }),
    ).resolves.toMatchObject({ outcome: 'APPLIED' });
    expect(transport.calls.map(({ path }) => path.split('/')[3])).toEqual([
      'loyaltyClass',
      'loyaltyObject',
      'loyaltyObject',
      'loyaltyClass',
      'loyaltyObject',
    ]);
  });

  it('adds a notifying message to the back of the card (FID-88)', async () => {
    const transport = new RecordingTransport([200]);
    const message = {
      id: 'reminder-0d9c8b7a',
      header: 'Bienvenue chez Café Atlas',
      body: 'Votre carte est prête.',
      displayFrom: new Date('2026-12-17T10:00:00Z'),
      displayUntil: new Date('2026-12-24T10:00:00Z'),
    };
    await expect(
      new GoogleWalletCardProvider(config, transport).notify({ content, message }),
    ).resolves.toMatchObject({ outcome: 'APPLIED' });
    expect(transport.calls).toEqual([
      {
        method: 'POST',
        path: `/walletobjects/v1/loyaltyObject/${config.issuerId}.${content.cardId}/addMessage`,
        body: {
          message: {
            id: 'reminder-0d9c8b7a',
            header: 'Bienvenue chez Café Atlas',
            body: 'Votre carte est prête.',
            messageType: 'TEXT_AND_NOTIFY',
            displayInterval: {
              start: { date: '2026-12-17T10:00:00.000Z' },
              end: { date: '2026-12-24T10:00:00.000Z' },
            },
          },
        },
      },
    ]);

    const translated = new RecordingTransport([200]);
    await new GoogleWalletCardProvider(config, translated).notify({
      content,
      message: {
        ...message,
        arabic: { header: 'مرحبًا بك في Café Atlas', body: 'بطاقتك جاهزة.' },
        darija: { header: 'مرحبا بيك عند Café Atlas', body: 'الكارط ديالك واجدة.' },
      },
    });
    expect(translated.calls[0]?.body.message).toMatchObject({
      header: 'Bienvenue chez Café Atlas',
      localizedHeader: {
        defaultValue: { language: 'fr', value: 'Bienvenue chez Café Atlas' },
        translatedValues: [
          { language: 'ar', value: 'مرحبًا بك في Café Atlas' },
          { language: 'ar-MA', value: 'مرحبا بيك عند Café Atlas' },
        ],
      },
      localizedBody: {
        defaultValue: { language: 'fr', value: 'Votre carte est prête.' },
        translatedValues: [
          { language: 'ar', value: 'بطاقتك جاهزة.' },
          { language: 'ar-MA', value: 'الكارط ديالك واجدة.' },
        ],
      },
    });

    const notSaved = new RecordingTransport([404]);
    await expect(
      new GoogleWalletCardProvider(config, notSaved).notify({ content, message }),
    ).resolves.toEqual({ outcome: 'REJECTED', retryable: true, code: 'WALLET_CARD_NOT_SAVED_YET' });
    const quota = new RecordingTransport([429]);
    await expect(
      new GoogleWalletCardProvider(config, quota).notify({ content, message }),
    ).resolves.toEqual({ outcome: 'REJECTED', retryable: true, code: 'GOOGLE_WALLET_HTTP_429' });
    const inactive = new RecordingTransport([200]);
    await expect(
      new GoogleWalletCardProvider(config, inactive).notify({
        content: { ...content, state: 'INACTIVE' },
        message,
      }),
    ).resolves.toEqual({ outcome: 'REJECTED', retryable: false, code: 'WALLET_CARD_INACTIVE' });
    expect(inactive.calls).toHaveLength(0);
    await expect(
      new GoogleWalletCardProvider(config).notify({ content, message }),
    ).resolves.toMatchObject({ code: 'WALLET_PROVIDER_NOT_CONFIGURED' });
  });
});
