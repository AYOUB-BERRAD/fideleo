import {
  defaultWalletReminderSettings,
  WalletReminderError,
  type WalletReminderOverview,
  type WalletReminderSettings,
  type WalletReminderSettingsRepository,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import {
  GetWalletReminders,
  UpdateWalletReminders,
  walletReminderPreviews,
} from './wallet-reminders';

const tenantId = '3f1d8c2a-5b6e-4f70-8a91-b2c3d4e5f607';
const now = new Date('2026-12-17T10:00:00.000Z');

class MemorySettings implements WalletReminderSettingsRepository {
  settings: WalletReminderSettings = { ...defaultWalletReminderSettings };
  saved: unknown[] = [];
  async overview(): Promise<WalletReminderOverview> {
    return {
      merchantName: 'Café Atlas',
      settings: this.settings,
      sentLast30Days: { welcome: 3, rewardReady: 1, winback: 0, birthday: 0 },
    };
  }
  async save(input: { settings: WalletReminderSettings }) {
    this.saved.push(input);
    this.settings = input.settings;
  }
}

describe('Wallet reminder settings (FID-88)', () => {
  it('reads and saves the settings of the current merchant', async () => {
    const repository = new MemorySettings();
    await expect(
      new GetWalletReminders({ repository, now: () => now }).execute(tenantId),
    ).resolves.toMatchObject({ settings: defaultWalletReminderSettings });
    const updated = await new UpdateWalletReminders({ repository, now: () => now }).execute({
      tenantId,
      staffMembershipId: 'staff-1',
      settings: { ...defaultWalletReminderSettings, winbackEnabled: false, winbackDays: 45 },
    });
    expect(updated.settings).toMatchObject({ winbackEnabled: false, winbackDays: 45 });
    expect(repository.saved).toEqual([
      {
        tenantId,
        staffMembershipId: 'staff-1',
        now,
        settings: { ...defaultWalletReminderSettings, winbackEnabled: false, winbackDays: 45 },
      },
    ]);
  });

  it('refuses an out-of-range absence delay without saving', async () => {
    const repository = new MemorySettings();
    await expect(
      new UpdateWalletReminders({ repository, now: () => now }).execute({
        tenantId,
        staffMembershipId: 'staff-1',
        settings: { ...defaultWalletReminderSettings, winbackDays: 7 },
      }),
    ).rejects.toBeInstanceOf(WalletReminderError);
    expect(repository.saved).toHaveLength(0);
  });

  it('previews the four default texts with the merchant name', () => {
    expect(walletReminderPreviews('Café Atlas')).toEqual([
      {
        kind: 'WELCOME',
        message: {
          header: 'Bienvenue chez Café Atlas',
          body: 'Votre carte est prête. Montrez-la à chaque passage pour cumuler vos tampons.',
        },
      },
      {
        kind: 'REWARD_READY',
        message: {
          header: 'Votre récompense est prête',
          body: 'Votre récompense vous attend chez Café Atlas. Donnez votre code de retrait au comptoir.',
        },
      },
      {
        kind: 'WINBACK',
        message: {
          header: 'Café Atlas pense à vous',
          body: 'Cela fait un moment ! Votre carte vous attend avec 6/10 tampons.',
        },
      },
      {
        kind: 'BIRTHDAY',
        message: {
          header: 'Joyeux anniversaire !',
          body: 'Toute l’équipe de Café Atlas vous souhaite un très joyeux anniversaire.',
        },
      },
    ]);
  });
});
