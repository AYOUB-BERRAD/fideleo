import {
  buildWalletCardContent,
  normalizeWalletReminderSettings,
  renderWalletReminder,
  walletReminderKinds,
  type WalletReminderKind,
  type WalletReminderMessage,
  type WalletReminderOverview,
  type WalletReminderSettings,
  type WalletReminderSettingsRepository,
} from '@fideleo/domain';

/**
 * Réglages des relances Wallet du commerce (FID-88, ADR-020 proposé). Les textes ne sont pas
 * modifiables : l'écran montre un aperçu des textes par défaut, sur une carte d'exemple.
 */
export interface WalletReminderPreview {
  kind: WalletReminderKind;
  message: WalletReminderMessage;
}

export function walletReminderPreviews(merchantName: string): WalletReminderPreview[] {
  const content = buildWalletCardContent({
    tenantId: '00000000-0000-4000-8000-000000000000',
    walletCardId: '00000000-0000-4000-8000-000000000000',
    membershipStatus: 'ACTIVE',
    cardRevoked: false,
    merchantName,
    programName: 'Carte de fidélité',
    mode: 'VISITS',
    availableUnits: 10n,
    nextReward: { name: 'Votre récompense', costUnits: 10n },
    holderDisplayName: null,
    brandColor: '#00838F',
    logoUrl: null,
    cardCode: null,
    withdrawalCode: '0000',
  });
  const absent = { ...content, stamps: { filled: 6, total: 10 } };
  return walletReminderKinds.map((kind) => ({
    kind,
    message: renderWalletReminder(kind, kind === 'WINBACK' ? absent : content),
  }));
}

export class GetWalletReminders {
  constructor(
    private readonly dependencies: {
      repository: WalletReminderSettingsRepository;
      now: () => Date;
    },
  ) {}

  execute(tenantId: string): Promise<WalletReminderOverview> {
    return this.dependencies.repository.overview(tenantId, this.dependencies.now());
  }
}

export class UpdateWalletReminders {
  constructor(
    private readonly dependencies: {
      repository: WalletReminderSettingsRepository;
      now: () => Date;
    },
  ) {}

  async execute(command: {
    tenantId: string;
    staffMembershipId: string;
    settings: WalletReminderSettings;
  }): Promise<WalletReminderOverview> {
    const settings = normalizeWalletReminderSettings(command.settings);
    const now = this.dependencies.now();
    await this.dependencies.repository.save({
      tenantId: command.tenantId,
      settings,
      staffMembershipId: command.staffMembershipId,
      now,
    });
    return this.dependencies.repository.overview(command.tenantId, now);
  }
}
