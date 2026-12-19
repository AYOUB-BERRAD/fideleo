import {
  decideWalletReminder,
  maximumWalletReminderAttempts,
  renderWalletReminder,
  walletReminderDisplayMs,
  walletReminderRetryDelayMs,
  type ClaimedWalletReminder,
  type WalletCardContent,
  type WalletCardProvider,
  type WalletCardProviderKind,
  type WalletCardUpsertResult,
  type WalletReminderCompletion,
  type WalletReminderRepository,
} from '@fideleo/domain';

export interface WalletReminderPollMetrics {
  enqueued: number;
  claimed: number;
  sent: number;
  skipped: number;
  retried: number;
  failed: number;
}

const errorCodePattern = /^[A-Z0-9_]{1,80}$/u;
const safeCode = (code: string): string =>
  errorCodePattern.test(code) ? code : 'WALLET_PROVIDER_ERROR';

/**
 * Relances Wallet automatiques (FID-88, ADR-020).
 *
 * À chaque passage : crée les relances « client absent » dues (au plus toutes les
 * `winbackScanMs`), puis envoie les relances dues une à une. La décision d'envoi est reprise sur
 * l'état relu de la carte, juste avant l'appel au fournisseur.
 */
export class WalletReminderPoller {
  private lastWinbackScan = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly repository: WalletReminderRepository,
    private readonly providers: ReadonlyMap<WalletCardProviderKind, WalletCardProvider>,
    private readonly options: {
      owner: string;
      leaseMs: number;
      batchSize: number;
      winbackScanMs: number;
      winbackBatchSize: number;
    },
    private readonly now: () => Date = () => new Date(),
  ) {}

  async processOnce(): Promise<WalletReminderPollMetrics> {
    const metrics: WalletReminderPollMetrics = {
      enqueued: 0,
      claimed: 0,
      sent: 0,
      skipped: 0,
      retried: 0,
      failed: 0,
    };
    const scanAt = this.now();
    if (scanAt.getTime() - this.lastWinbackScan >= this.options.winbackScanMs) {
      metrics.enqueued =
        (await this.repository.enqueueWinbacks({
          now: scanAt,
          limit: this.options.winbackBatchSize,
        })) +
        (await this.repository.enqueueBirthdays({
          now: scanAt,
          limit: this.options.winbackBatchSize,
        }));
      this.lastWinbackScan = scanAt.getTime();
    }

    for (let index = 0; index < this.options.batchSize; index++) {
      const [reminder] = await this.repository.claimDue({
        owner: this.options.owner,
        now: this.now(),
        leaseMs: this.options.leaseMs,
        limit: 1,
      });
      if (!reminder) break;
      metrics.claimed++;
      let completion = await this.deliver(reminder);
      if (completion.outcome !== 'SENT')
        completion = { ...completion, code: safeCode(completion.code) };
      if (completion.outcome === 'SENT') metrics.sent++;
      if (completion.outcome === 'SKIPPED') metrics.skipped++;
      if (completion.outcome === 'RETRY') metrics.retried++;
      if (completion.outcome === 'FAILED') metrics.failed++;
      await this.repository.complete({
        reminder,
        owner: this.options.owner,
        now: this.now(),
        completion,
      });
    }
    return metrics;
  }

  private async deliver(reminder: ClaimedWalletReminder): Promise<WalletReminderCompletion> {
    const provider = this.providers.get(reminder.provider);
    if (!provider) return { outcome: 'FAILED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' };

    let content: WalletCardContent | null;
    try {
      content = await this.repository.loadContent(reminder, this.now());
    } catch {
      return this.retry(reminder, 'WALLET_CARD_SOURCE_UNAVAILABLE');
    }
    if (!content) return { outcome: 'SKIPPED', code: 'WALLET_CARD_SOURCE_MISSING' };

    const now = this.now();
    const decision = decideWalletReminder({ reminder, content, now });
    if (decision.action === 'SKIP') return { outcome: 'SKIPPED', code: decision.code };
    if (decision.action === 'DEFER')
      return { outcome: 'RETRY', code: decision.code, retryAt: decision.until };

    const message = renderWalletReminder(reminder.kind, content);
    let result: WalletCardUpsertResult;
    try {
      result = await provider.notify({
        content,
        message: {
          id: `fideleo-reminder-${reminder.id}`,
          ...message,
          displayFrom: now,
          displayUntil: new Date(now.getTime() + walletReminderDisplayMs),
        },
      });
    } catch {
      result = { outcome: 'UNKNOWN', code: 'WALLET_TRANSPORT_FAILED' };
    }
    if (result.outcome === 'APPLIED') return { outcome: 'SENT' };
    // Même identifiant de message à chaque essai : un renvoi après un résultat inconnu ne
    // produit pas de doublon chez le fournisseur.
    if (result.outcome === 'UNKNOWN' || result.retryable) return this.retry(reminder, result.code);
    return { outcome: 'FAILED', code: result.code };
  }

  private retry(reminder: ClaimedWalletReminder, code: string): WalletReminderCompletion {
    if (reminder.attemptCount + 1 >= maximumWalletReminderAttempts)
      return { outcome: 'FAILED', code };
    return {
      outcome: 'RETRY',
      code,
      retryAt: new Date(this.now().getTime() + walletReminderRetryDelayMs(reminder.attemptCount)),
    };
  }
}
