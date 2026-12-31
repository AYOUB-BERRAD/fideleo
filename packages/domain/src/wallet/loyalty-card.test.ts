import { describe, expect, it } from 'vitest';
import {
  DisabledWalletCardProvider,
  WalletCardError,
  WalletCardProviderSimulator,
  buildWalletCardContent,
  encodeWalletCardCode,
  isWalletCardCode,
  maximumWalletCardLocations,
  walletCardId,
  type WalletCardSource,
} from './loyalty-card';

const code = encodeWalletCardCode(new Uint8Array(16).fill(0xab));
const source: WalletCardSource = {
  tenantId: '3f1d8c2a-5b6e-4f70-8a91-b2c3d4e5f607',
  walletCardId: 'A1B2C3D4-E5F6-4a7b-8c9d-0e1f2a3b4c5d',
  membershipStatus: 'ACTIVE',
  cardRevoked: false,
  merchantName: 'Café Atlas',
  programName: 'Carte café',
  mode: 'VISITS',
  availableUnits: 7n,
  nextReward: { name: 'Café offert', costUnits: 10n },
  holderDisplayName: 'Salma',
  brandColor: '#6d2c15',
  logoUrl: 'https://cdn.example.test/logo.png',
  cardCode: code,
};

describe('Wallet card code', () => {
  it('encodes 16 random bytes as a versioned 26-character base32 code', () => {
    expect(code).toMatch(/^FDC1-[A-Z2-7]{26}$/u);
    expect(isWalletCardCode(code)).toBe(true);
    expect(encodeWalletCardCode(new Uint8Array(16))).toBe(`FDC1-${'A'.repeat(26)}`);
    expect(encodeWalletCardCode(new Uint8Array(16).fill(1))).not.toBe(
      encodeWalletCardCode(new Uint8Array(16).fill(2)),
    );
  });

  it('refuses another entropy size and foreign formats', () => {
    expect(() => encodeWalletCardCode(new Uint8Array(15))).toThrow(WalletCardError);
    expect(isWalletCardCode('FDC1-abc')).toBe(false);
    expect(isWalletCardCode(code.toLowerCase())).toBe(false);
  });
});

describe('buildWalletCardContent', () => {
  it('shows stamps for a visits program and the distance to the next reward', () => {
    const content = buildWalletCardContent(source);
    expect(content).toMatchObject({
      cardId: 'card-a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      state: 'ACTIVE',
      balanceLabel: 'Tampons',
      balanceValue: '7',
      stamps: { filled: 7, total: 10 },
      nextRewardLabel: 'Café offert : encore 3 tampons',
      brandColor: '#6D2C15',
      barcode: { format: 'QR_CODE', value: code, alternateText: code },
    });
  });

  it('caps filled stamps, announces an available reward and never shows a negative balance', () => {
    expect(buildWalletCardContent({ ...source, availableUnits: 12n })).toMatchObject({
      stamps: { filled: 10, total: 10 },
      nextRewardLabel: 'Café offert : disponible',
    });
    expect(buildWalletCardContent({ ...source, availableUnits: -4n })).toMatchObject({
      balanceValue: '0',
      stamps: { filled: 0, total: 10 },
    });
  });

  it('uses a counter instead of stamps for points or long stamp cards', () => {
    expect(
      buildWalletCardContent({
        ...source,
        mode: 'POINTS',
        availableUnits: 1250n,
        nextReward: { name: 'Dessert', costUnits: 1251n },
      }),
    ).toMatchObject({
      balanceLabel: 'Points',
      balanceValue: '1 250',
      stamps: null,
      nextRewardLabel: 'Dessert : encore 1 point',
    });
    expect(
      buildWalletCardContent({ ...source, nextReward: { name: 'Coupe', costUnits: 25n } }).stamps,
    ).toBeNull();
    expect(buildWalletCardContent({ ...source, nextReward: null }).nextRewardLabel).toBeNull();
  });

  it('carries the Arabic texts, keeping the merchant names as typed (FID-90)', () => {
    expect(buildWalletCardContent(source).arabic).toEqual({
      balanceLabel: 'الطوابع',
      nextRewardLabel: 'Café offert · الطوابع المتبقية: 3',
      nextRewardName: 'Café offert',
      reviewLabel: 'شارك رأيك على Google',
    });
    expect(buildWalletCardContent({ ...source, availableUnits: 12n }).arabic.nextRewardLabel).toBe(
      'Café offert: متاحة',
    );
    expect(
      buildWalletCardContent({
        ...source,
        mode: 'POINTS',
        availableUnits: 1250n,
        nextReward: { name: 'Dessert', costUnits: 1251n },
      }).arabic,
    ).toMatchObject({ balanceLabel: 'النقاط', nextRewardLabel: 'Dessert · النقاط المتبقية: 1' });
    expect(buildWalletCardContent({ ...source, nextReward: null }).arabic).toMatchObject({
      nextRewardLabel: null,
      nextRewardName: null,
    });
  });

  it('carries the darija texts next to the Arabic ones (FID-106)', () => {
    expect(buildWalletCardContent(source).darija).toEqual({
      balanceLabel: 'الطوابع',
      nextRewardLabel: 'Café offert · الطوابع اللي باقيين: 3',
      nextRewardName: 'Café offert',
      reviewLabel: 'عطينا رأيك على Google',
    });
    expect(buildWalletCardContent({ ...source, availableUnits: 12n }).darija.nextRewardLabel).toBe(
      'Café offert: واجد',
    );
    expect(
      buildWalletCardContent({
        ...source,
        mode: 'POINTS',
        availableUnits: 1250n,
        nextReward: { name: 'Dessert', costUnits: 1251n },
      }).darija,
    ).toMatchObject({ balanceLabel: 'النقط', nextRewardLabel: 'Dessert · النقط اللي باقيين: 1' });
  });

  it('omits the QR on updates, where the raw code is no longer known', () => {
    expect(buildWalletCardContent({ ...source, cardCode: null }).barcode).toBeNull();
  });

  it('deactivates a revoked or replaced card', () => {
    expect(buildWalletCardContent({ ...source, cardRevoked: true }).state).toBe('INACTIVE');
  });

  it('deactivates the card of a suspended or closed Membership', () => {
    expect(buildWalletCardContent({ ...source, membershipStatus: 'SUSPENDED' }).state).toBe(
      'INACTIVE',
    );
    expect(buildWalletCardContent({ ...source, membershipStatus: 'CLOSED' }).state).toBe(
      'INACTIVE',
    );
  });

  it.each([
    { brandColor: 'red' },
    { cardCode: 'not-a-card-code' },
    { logoUrl: 'http://insecure.test/logo.png' },
    { merchantName: '  ' },
    { holderDisplayName: 'Salma\u0007' },
    { nextReward: { name: 'Gratuit', costUnits: 0n } },
    { tenantId: 'tenant' },
    { storeLocations: [{ latitude: 91, longitude: -9.77 }] },
    { storeLocations: [{ latitude: 31.51, longitude: Number.NaN }] },
  ])('rejects invalid source %#', (override) =>
    expect(() => buildWalletCardContent({ ...source, ...override })).toThrow(WalletCardError),
  );

  it('accepts the 120-character names allowed for tenants, programs and rewards', () => {
    const name = 'N'.repeat(120);
    const content = buildWalletCardContent({
      ...source,
      merchantName: name,
      programName: name,
      nextReward: { name, costUnits: 1n },
    });
    expect([content.merchantName, content.programName]).toEqual([name, name]);
    expect(() => buildWalletCardContent({ ...source, merchantName: 'N'.repeat(121) })).toThrow(
      WalletCardError,
    );
  });

  it('carries rounded, distinct store locations for proximity notifications', () => {
    expect(buildWalletCardContent(source).storeLocations).toEqual([]);
    const content = buildWalletCardContent({
      ...source,
      storeLocations: [
        { latitude: 31.5084926123, longitude: -9.7595041987 },
        { latitude: 31.50849261, longitude: -9.75950419 },
        { latitude: 33.5731, longitude: -7.5898 },
      ],
    });
    expect(content.storeLocations).toEqual([
      { latitude: 31.508493, longitude: -9.759504 },
      { latitude: 33.5731, longitude: -7.5898 },
    ]);
  });

  it('shows the withdrawal code only while a reward is available (FID-85)', () => {
    expect(buildWalletCardContent({ ...source, withdrawalCode: '0427' }).withdrawalCode).toBeNull();
    expect(
      buildWalletCardContent({ ...source, availableUnits: 10n, withdrawalCode: '0427' })
        .withdrawalCode,
    ).toBe('0427');
    expect(
      buildWalletCardContent({
        ...source,
        availableUnits: 10n,
        withdrawalCode: '0427',
        membershipStatus: 'SUSPENDED',
      }).withdrawalCode,
    ).toBeNull();
    expect(() => buildWalletCardContent({ ...source, withdrawalCode: '12a4' })).toThrow(
      WalletCardError,
    );
  });

  it('offers a neutral Google review link on active cards only (FID-86)', () => {
    const reviewUrl = 'https://g.page/r/CabcDEF123/review';
    expect(buildWalletCardContent(source).reviewLink).toBeNull();
    expect(buildWalletCardContent({ ...source, googleReviewUrl: reviewUrl }).reviewLink).toEqual({
      uri: reviewUrl,
      label: 'Donner votre avis sur Google',
    });
    expect(
      buildWalletCardContent({ ...source, googleReviewUrl: reviewUrl, cardRevoked: true })
        .reviewLink,
    ).toBeNull();
    expect(
      buildWalletCardContent({ ...source, googleReviewUrl: reviewUrl, membershipStatus: 'CLOSED' })
        .reviewLink,
    ).toBeNull();
    expect(() =>
      buildWalletCardContent({ ...source, googleReviewUrl: 'http://g.page/r/abc' }),
    ).toThrow(WalletCardError);
  });

  it('keeps at most ten store locations, the provider limit', () => {
    const storeLocations = Array.from({ length: 12 }, (_, index) => ({
      latitude: 30 + index / 100,
      longitude: -9,
    }));
    const content = buildWalletCardContent({ ...source, storeLocations });
    expect(content.storeLocations).toHaveLength(maximumWalletCardLocations);
    expect(content.storeLocations[9]).toEqual({ latitude: 30.09, longitude: -9 });
  });

  it('derives the provider id from the card only', () => {
    expect(walletCardId(source.walletCardId)).not.toContain(source.tenantId);
    expect(() => walletCardId('customer@example.test')).toThrow(WalletCardError);
  });
});

describe('Wallet card providers', () => {
  const command = { content: buildWalletCardContent(source), revision: 2n };

  it('fails closed until a provider is configured', async () => {
    const provider = new DisabledWalletCardProvider('APPLE_WALLET');
    await expect(provider.saveLink(command)).resolves.toEqual({
      outcome: 'REJECTED',
      code: 'WALLET_PROVIDER_NOT_CONFIGURED',
    });
    await expect(provider.upsert(command)).resolves.toMatchObject({ retryable: false });
  });

  it('ignores an older revision in the simulator', async () => {
    const provider = new WalletCardProviderSimulator();
    await provider.upsert(command);
    await provider.upsert({
      content: buildWalletCardContent({ ...source, availableUnits: 1n }),
      revision: 1n,
    });
    expect(provider.card(command.content.cardId)?.balanceValue).toBe('7');
  });
});
