import { describe, expect, it } from 'vitest';
import { buildWalletCardContent, type WalletCardSource } from './loyalty-card';
import {
  WalletReminderError,
  decideWalletReminder,
  normalizeBirthday,
  defaultWalletReminderSettings,
  normalizeWalletReminderSettings,
  renderWalletReminder,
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
    ...overrides,
  };
}

describe('Wallet reminder texts (FID-88)', () => {
  it('writes neutral service messages, without offers', () => {
    const content = buildWalletCardContent(source);
    expect(renderWalletReminder('WELCOME', content)).toEqual({
      header: 'Bienvenue chez Café Atlas',
      body: 'Votre carte est prête. Montrez-la à chaque passage pour cumuler vos tampons.',
    });
    expect(
      renderWalletReminder(
        'REWARD_READY',
        buildWalletCardContent({ ...source, availableUnits: 10n, withdrawalCode: '0427' }),
      ),
    ).toEqual({
      header: 'Votre récompense est prête',
      body: 'Café offert vous attend chez Café Atlas. Donnez votre code de retrait au comptoir.',
    });
    expect(renderWalletReminder('WINBACK', content)).toEqual({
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
    expect(renderWalletReminder('BIRTHDAY', buildWalletCardContent(source))).toEqual({
      header: 'Joyeux anniversaire !',
      body: 'Toute l’équipe de Café Atlas vous souhaite un très joyeux anniversaire.',
    });
  });

  it('never exceeds the header and body limits', () => {
    const content = buildWalletCardContent({ ...source, merchantName: 'M'.repeat(120) });
    const message = renderWalletReminder('WINBACK', content);
    expect([...message.header]).toHaveLength(60);
    expect(message.header.endsWith('…')).toBe(true);
    expect([...renderWalletReminder('WELCOME', content).body].length).toBeLessThanOrEqual(200);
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
