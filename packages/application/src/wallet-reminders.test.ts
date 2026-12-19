import {
  defaultWalletReminderSettings,
  WalletReminderError,
  type WalletReminderOverview,
  type WalletReminderSettings,
  type WalletReminderSettingsRepository,
  type SendWalletMerchantMessageResult,
  type WalletMerchantMessageRepository,
  type WalletMerchantMessagesOverview,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import {
  GetWalletReminders,
  SendWalletMerchantMessage,
  UpdateWalletReminders,
  WalletMerchantMessageRefused,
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
    expect(walletReminderPreviews('Café Atlas')).toMatchObject([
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

describe('Merchant message on the Wallet card (FID-89)', () => {
  class MemoryMessages implements WalletMerchantMessageRepository {
    sent: unknown[] = [];
    result: SendWalletMerchantMessageResult = { status: 'SENT', recipients: 12 };
    next: Date | null = null;
    async overview(): Promise<WalletMerchantMessagesOverview> {
      return { merchantName: 'Café Atlas', audience: 12, nextAllowedAt: this.next, recent: [] };
    }
    async send(input: unknown) {
      this.sent.push(input);
      return this.result;
    }
  }
  const dependencies = (repository: MemoryMessages) => ({
    repository,
    now: () => now,
    newId: () => 'b2a1c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  });
  const command = {
    tenantId,
    staffMembershipId: '40000000-0000-4000-8000-000000000001',
    header: ' Offre du jour ',
    body: 'Un café offert pour deux achetés.',
  };

  it('cleans the text and sends it once', async () => {
    const repository = new MemoryMessages();
    await new SendWalletMerchantMessage(dependencies(repository)).execute(command);
    expect(repository.sent).toEqual([
      {
        tenantId,
        id: 'b2a1c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
        message: { header: 'Offre du jour', body: 'Un café offert pour deux achetés.' },
        staffMembershipId: command.staffMembershipId,
        now,
      },
    ]);
  });

  it('refuses an invalid text before any write, and reports the weekly cap', async () => {
    const repository = new MemoryMessages();
    await expect(
      new SendWalletMerchantMessage(dependencies(repository)).execute({ ...command, header: '' }),
    ).rejects.toBeInstanceOf(WalletReminderError);
    expect(repository.sent).toHaveLength(0);

    repository.result = { status: 'TOO_SOON' };
    repository.next = new Date('2026-12-20T10:00:00.000Z');
    await expect(
      new SendWalletMerchantMessage(dependencies(repository)).execute(command),
    ).rejects.toMatchObject({ code: 'WALLET_MESSAGE_TOO_SOON', nextAllowedAt: repository.next });
    repository.result = { status: 'NO_AUDIENCE' };
    await expect(
      new SendWalletMerchantMessage(dependencies(repository)).execute(command),
    ).rejects.toBeInstanceOf(WalletMerchantMessageRefused);
  });
});
