import { describe, expect, it } from 'vitest';
import { buildWalletCardContent, type WalletCardSource } from './loyalty-card';
import {
  WalletReminderError,
  decideWalletReminder,
  normalizeBirthday,
  defaultWalletReminderSettings,
  normalizeWalletMerchantMessage,
  normalizeWalletReminderSettings,
  nextWalletMerchantMessageAt,
  renderWalletReminder,
  walletMessageFor,
  walletReminderRetryDelayMs,
  type ClaimedWalletReminder,
} from './reminders';

const source: WalletCardSource = {
  tenantId: '3f1d8c2a-5b6e-4f70-8a91-b2c3d4e5f607',
  walletCardId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  membershipStatus: 'ACTIVE',
  cardRevoked: false,
  merchantName: 'Café Atlas',
  programName: 'Carte café',
  mode: 'VISITS',
  availableUnits: 7n,
  nextReward: { name: 'Café offert', costUnits: 10n },
  holderDisplayName: null,
  brandColor: '#00838F',
  logoUrl: null,
  cardCode: null,
};
const now = new Date('2026-12-17T10:00:00.000Z');
const day = 24 * 60 * 60 * 1000;

function reminder(overrides: Partial<ClaimedWalletReminder> = {}): ClaimedWalletReminder {
  return {
    id: '0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a',
    tenantId: source.tenantId,
    walletCardId: source.walletCardId,
    provider: 'GOOGLE_WALLET',
    kind: 'WELCOME',
    attemptCount: 0,
    createdAt: new Date(now.getTime() - 60_000),
    settings: { ...defaultWalletReminderSettings },
    lastSentAt: null,
    sentLast7Days: 0,
    lastVisitAt: null,
    timezone: 'Africa/Casablanca',
    walletConsent: false,
    merchantMessage: null,
    ...overrides,
  };
}

describe('Wallet reminder texts (FID-88)', () => {
  it('writes neutral service messages, without offers', () => {
    const content = buildWalletCardContent(source);
    expect(renderWalletReminder('WELCOME', content)).toMatchObject({
      header: 'Bienvenue chez Café Atlas',
      body: 'Votre carte est prête. Montrez-la à chaque passage pour cumuler vos tampons.',
    });
    expect(
      renderWalletReminder(
        'REWARD_READY',
        buildWalletCardContent({ ...source, availableUnits: 10n, withdrawalCode: '0427' }),
      ),
    ).toMatchObject({
      header: 'Votre récompense est prête',
      body: 'Café offert vous attend chez Café Atlas. Donnez votre code de retrait au comptoir.',
    });
    expect(renderWalletReminder('WINBACK', content)).toMatchObject({
      header: 'Café Atlas pense à vous',
      body: 'Cela fait un moment ! Votre carte vous attend avec 7/10 tampons.',
    });
    expect(
      renderWalletReminder(
        'WINBACK',
        buildWalletCardContent({ ...source, mode: 'POINTS', availableUnits: 120n }),
      ).body,
    ).toBe('Cela fait un moment ! Votre carte vous attend avec 120 points.');
  });

  it('wishes a happy birthday without any offer (FID-88 step 2)', () => {
    expect(renderWalletReminder('BIRTHDAY', buildWalletCardContent(source))).toMatchObject({
      header: 'Joyeux anniversaire !',
      body: 'Toute l’équipe de Café Atlas vous souhaite un très joyeux anniversaire.',
    });
  });

  it('adds the Arabic version of every default text (FID-90)', () => {
    const content = buildWalletCardContent(source);
    expect(renderWalletReminder('WELCOME', content).arabic).toEqual({
      header: 'مرحبًا بك في Café Atlas',
      body: 'بطاقتك جاهزة. أظهرها في كل زيارة لجمع الطوابع.',
    });
    expect(
      renderWalletReminder(
        'REWARD_READY',
        buildWalletCardContent({ ...source, availableUnits: 10n, withdrawalCode: '0427' }),
      ).arabic,
    ).toEqual({
      header: 'مكافأتك جاهزة',
      body: 'Café offert في انتظارك لدى Café Atlas. قدّم رمز الاستلام عند الصندوق.',
    });
    expect(renderWalletReminder('WINBACK', content).arabic).toEqual({
      header: 'Café Atlas في انتظارك',
      body: 'مرّ وقت على زيارتك الأخيرة! بطاقتك في انتظارك (الطوابع: 7/10).',
    });
    expect(renderWalletReminder('BIRTHDAY', content).arabic).toEqual({
      header: 'عيد ميلاد سعيد!',
      body: 'يتمنى لك فريق Café Atlas عيد ميلاد سعيدًا.',
    });
    expect(
      renderWalletReminder(
        'WINBACK',
        buildWalletCardContent({ ...source, mode: 'POINTS', availableUnits: 120n }),
      ).arabic?.body,
    ).toBe('مرّ وقت على زيارتك الأخيرة! بطاقتك في انتظارك (النقاط: 120).');
  });

  it('adds the darija version of every default text (FID-106)', () => {
    const content = buildWalletCardContent(source);
    expect(renderWalletReminder('WELCOME', content).darija).toEqual({
      header: 'مرحبا بيك عند Café Atlas',
      body: 'الكارط ديالك واجدة. ورّيها كل مرة تجي باش تجمع الطوابع.',
    });
    expect(
      renderWalletReminder(
        'REWARD_READY',
        buildWalletCardContent({ ...source, availableUnits: 10n, withdrawalCode: '0427' }),
      ).darija,
    ).toEqual({
      header: 'الكادو ديالك واجد',
      body: 'Café offert كيتسناك عند Café Atlas. عطي كود الكادو فلاكيس.',
    });
    expect(renderWalletReminder('WINBACK', content).darija).toEqual({
      header: 'توحشناك عند Café Atlas',
      body: 'هادي مدة ما جيتي! الكارط ديالك كتسناك (الطوابع: 7/10).',
    });
    expect(renderWalletReminder('BIRTHDAY', content).darija).toEqual({
      header: 'عيد ميلاد سعيد!',
      body: 'الفرقة ديال Café Atlas كاملة كتمنى ليك عيد ميلاد سعيد.',
    });
    expect(
      renderWalletReminder(
        'WINBACK',
        buildWalletCardContent({ ...source, mode: 'POINTS', availableUnits: 120n }),
      ).darija?.body,
    ).toBe('هادي مدة ما جيتي! الكارط ديالك كتسناك (النقط: 120).');
  });

  it('never exceeds the header and body limits', () => {
    const content = buildWalletCardContent({ ...source, merchantName: 'M'.repeat(120) });
    const message = renderWalletReminder('WINBACK', content);
    expect([...message.header]).toHaveLength(60);
    expect(message.header.endsWith('…')).toBe(true);
    expect([...renderWalletReminder('WELCOME', content).body].length).toBeLessThanOrEqual(200);
    expect([...(message.arabic?.header ?? '')]).toHaveLength(60);
  });
});

describe('Wallet reminder settings', () => {
  it('accepts 14 to 180 days and refuses anything else', () => {
    expect(
      normalizeWalletReminderSettings({ ...defaultWalletReminderSettings, winbackDays: 14 }),
    ).toMatchObject({ winbackDays: 14 });
    for (const winbackDays of [13, 181, 30.5])
      expect(() =>
        normalizeWalletReminderSettings({ ...defaultWalletReminderSettings, winbackDays }),
      ).toThrow(WalletReminderError);
    expect(() =>
      normalizeWalletReminderSettings({
        ...defaultWalletReminderSettings,
        welcomeEnabled: 'yes' as unknown as boolean,
      }),
    ).toThrow(WalletReminderError);
  });
});

describe('Wallet reminder decision', () => {
  const content = buildWalletCardContent(source);

  it('sends a due welcome', () => {
    expect(decideWalletReminder({ reminder: reminder(), content, now })).toEqual({
      action: 'SEND',
    });
  });

  it('skips disabled, expired and inactive cards', () => {
    expect(
      decideWalletReminder({
        reminder: reminder({
          settings: { ...defaultWalletReminderSettings, welcomeEnabled: false },
        }),
        content,
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_REMINDER_DISABLED' });
    expect(
      decideWalletReminder({
        reminder: reminder({ createdAt: new Date(now.getTime() - 8 * day) }),
        content,
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_REMINDER_EXPIRED' });
    expect(
      decideWalletReminder({
        reminder: reminder(),
        content: buildWalletCardContent({ ...source, cardRevoked: true }),
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_CARD_INACTIVE' });
  });

  it('sends a reward reminder only while the reward is still available', () => {
    expect(
      decideWalletReminder({ reminder: reminder({ kind: 'REWARD_READY' }), content, now }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_REWARD_NOT_AVAILABLE' });
    expect(
      decideWalletReminder({
        reminder: reminder({ kind: 'REWARD_READY' }),
        content: buildWalletCardContent({ ...source, availableUnits: 10n, withdrawalCode: '0427' }),
        now,
      }),
    ).toEqual({ action: 'SEND' });
  });

  it('drops a winback when the customer came back', () => {
    expect(
      decideWalletReminder({
        reminder: reminder({ kind: 'WINBACK', lastVisitAt: new Date(now.getTime() - 3 * day) }),
        content,
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_CUSTOMER_CAME_BACK' });
    expect(
      decideWalletReminder({
        reminder: reminder({ kind: 'WINBACK', lastVisitAt: new Date(now.getTime() - 31 * day) }),
        content,
        now,
      }),
    ).toEqual({ action: 'SEND' });
  });

  it('waits 24 hours after the previous reminder on the same card', () => {
    const lastSentAt = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    expect(decideWalletReminder({ reminder: reminder({ lastSentAt }), content, now })).toEqual({
      action: 'DEFER',
      until: new Date(lastSentAt.getTime() + day),
      code: 'WALLET_REMINDER_RECENTLY_SENT',
    });
  });

  it('keeps to 3 reminders a week and stays silent from 21:00 to 09:00 local (RG-12)', () => {
    expect(
      decideWalletReminder({ reminder: reminder({ sentLast7Days: 3 }), content, now }),
    ).toEqual({
      action: 'DEFER',
      until: new Date(now.getTime() + day),
      code: 'WALLET_REMINDER_WEEKLY_CAP',
    });
    // 22:10 dans un commerce à l'heure UTC : report à 9:00 locale.
    const night = new Date('2026-12-17T22:10:00.000Z');
    expect(
      decideWalletReminder({
        reminder: reminder({ createdAt: night, timezone: 'UTC' }),
        content,
        now: night,
      }),
    ).toEqual({
      action: 'DEFER',
      until: new Date('2026-12-18T09:00:00.000Z'),
      code: 'WALLET_REMINDER_QUIET_HOURS',
    });
    // Même heure UTC, mais 9:10 à Tokyo : l'envoi part.
    expect(
      decideWalletReminder({
        reminder: reminder({ createdAt: night, timezone: 'Asia/Tokyo' }),
        content,
        now: new Date('2026-12-18T00:10:00.000Z'),
      }),
    ).toEqual({ action: 'SEND' });
  });

  it('sends a birthday message only with the Wallet consent, on the day', () => {
    expect(
      decideWalletReminder({ reminder: reminder({ kind: 'BIRTHDAY' }), content, now }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_CONSENT_MISSING' });
    expect(
      decideWalletReminder({
        reminder: reminder({ kind: 'BIRTHDAY', walletConsent: true }),
        content,
        now,
      }),
    ).toEqual({ action: 'SEND' });
    expect(
      decideWalletReminder({
        reminder: reminder({
          kind: 'BIRTHDAY',
          walletConsent: true,
          createdAt: new Date(now.getTime() - 21 * 60 * 60 * 1000),
        }),
        content,
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_REMINDER_EXPIRED' });
    expect(
      decideWalletReminder({
        reminder: reminder({
          kind: 'BIRTHDAY',
          walletConsent: true,
          settings: { ...defaultWalletReminderSettings, birthdayEnabled: false },
        }),
        content,
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_REMINDER_DISABLED' });
  });

  it('accepts only real days of the year, 29 February included', () => {
    expect(normalizeBirthday({ month: 2, day: 29 })).toEqual({ month: 2, day: 29 });
    for (const value of [
      { month: 2, day: 30 },
      { month: 4, day: 31 },
      { month: 13, day: 1 },
      { month: 1, day: 0 },
      { month: 1.5, day: 1 },
    ])
      expect(() => normalizeBirthday(value)).toThrow(WalletReminderError);
  });

  it('backs off between attempts, up to 6 hours', () => {
    expect(walletReminderRetryDelayMs(0)).toBe(300_000);
    expect(walletReminderRetryDelayMs(1)).toBe(600_000);
    expect(walletReminderRetryDelayMs(20)).toBe(6 * 60 * 60 * 1000);
  });
});

describe('Merchant message on the Wallet card (FID-89)', () => {
  const content = buildWalletCardContent(source);
  const message = {
    header: 'Offre du jour',
    body: 'Un café offert pour deux achetés, aujourd’hui.',
  };
  const merchant = (overrides: Partial<ClaimedWalletReminder> = {}) =>
    reminder({ kind: 'MERCHANT', walletConsent: true, merchantMessage: message, ...overrides });

  it('sends the merchant text only with the WALLET consent, whatever the reminder settings', () => {
    const settings = {
      ...defaultWalletReminderSettings,
      welcomeEnabled: false,
      rewardReadyEnabled: false,
      winbackEnabled: false,
      birthdayEnabled: false,
    };
    expect(decideWalletReminder({ reminder: merchant({ settings }), content, now })).toEqual({
      action: 'SEND',
    });
    expect(walletMessageFor(merchant(), content)).toEqual(message);
    expect(
      decideWalletReminder({ reminder: merchant({ walletConsent: false }), content, now }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_CONSENT_MISSING' });
    expect(
      decideWalletReminder({ reminder: merchant({ merchantMessage: null }), content, now }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_MESSAGE_MISSING' });
  });

  it('keeps the per-card caps and drops a message older than 48 hours', () => {
    expect(
      decideWalletReminder({
        reminder: merchant({ lastSentAt: new Date(now.getTime() - 3_600_000) }),
        content,
        now,
      }),
    ).toMatchObject({ action: 'DEFER', code: 'WALLET_REMINDER_RECENTLY_SENT' });
    expect(
      decideWalletReminder({
        reminder: merchant({ createdAt: new Date(now.getTime() - 49 * 3_600_000) }),
        content,
        now,
      }),
    ).toEqual({ action: 'SKIP', code: 'WALLET_REMINDER_EXPIRED' });
  });

  it('cleans the text and refuses empty, too long or control characters', () => {
    expect(
      normalizeWalletMerchantMessage({ header: '  Offre\n du jour ', body: 'Café\toffert' }),
    ).toEqual({ header: 'Offre du jour', body: 'Café offert' });
    for (const bad of [
      { header: '', body: 'Texte' },
      { header: 'Titre', body: ' ' },
      { header: 'x'.repeat(41), body: 'Texte' },
      { header: 'Titre', body: 'x'.repeat(201) },
      { header: 'Titre\u0007', body: 'Texte' },
    ])
      expect(() => normalizeWalletMerchantMessage(bad)).toThrow(WalletReminderError);
  });

  it('allows one merchant message every 7 days', () => {
    expect(nextWalletMerchantMessageAt(null, now)).toBeNull();
    expect(nextWalletMerchantMessageAt(new Date(now.getTime() - 2 * day), now)).toEqual(
      new Date(now.getTime() + 5 * day),
    );
    expect(nextWalletMerchantMessageAt(new Date(now.getTime() - 7 * day), now)).toBeNull();
  });
});
