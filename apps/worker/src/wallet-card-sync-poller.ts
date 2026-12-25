import { walletCardContentHash } from '@fideleo/application';
import { createHash } from 'node:crypto';
import {
  buildWalletCardContent,
  maximumWalletCardSyncAttempts,
  walletCardSyncRetryDelayMs,
  type ClaimedWalletCardSync,
  type WalletCardContent,
  type WalletCardProvider,
  type WalletCardProviderKind,
  type WalletCardSyncCompletion,
  type WalletCardSyncRepository,
  type WalletCardUpsertResult,
  type WalletReminderRepository,
} from '@fideleo/domain';

export interface WalletCardSyncPollMetrics {
  claimed: number;
  synced: number;
  unchanged: number;
  retried: number;
  failed: number;
}

const REVOKED_CARD_STATE_HASH = createHash('sha256').update('wallet-card-revoked').digest('hex');

const errorCodePattern = /^[A-Z0-9_]{1,80}$/u;
const safeCode = (code: string): string =>
  errorCodePattern.test(code) ? code : 'WALLET_PROVIDER_ERROR';

/**
 * Pousse l'état des cartes Wallet chez les fournisseurs (FID-78, ADR-014 §6).
 * PostgreSQL fait foi : en cas d'échec, la carte reste due et sera relue en entier au passage suivant.
 */
export class WalletCardSyncPoller {
  constructor(
    private readonly repository: WalletCardSyncRepository,
    private readonly providers: ReadonlyMap<WalletCardProviderKind, WalletCardProvider>,
    private readonly options: {
      owner: string;
      leaseMs: number;
      batchSize: number;
      /** Relance « récompense prête » (FID-88), demandée quand la carte montre une récompense. */
      rewardReminders?: Pick<WalletReminderRepository, 'enqueueRewardReady'>;
    },
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Réserve une carte à la fois : le bail ne couvre que l'appel en cours, jamais une file de
   * cartes en attente qu'un autre worker pourrait reprendre pendant qu'un envoi plus ancien est
   * encore en vol. Le bail doit dépasser la durée maximale d'un envoi (délais du transport).
   */
  async processOnce(): Promise<WalletCardSyncPollMetrics> {
    const metrics: WalletCardSyncPollMetrics = {
      claimed: 0,
      synced: 0,
      unchanged: 0,
      retried: 0,
      failed: 0,
    };
    for (let index = 0; index < this.options.batchSize; index++) {
      const [claim] = await this.repository.claimDue({
        owner: this.options.owner,
        now: this.now(),
        leaseMs: this.options.leaseMs,
        limit: 1,
      });
      if (!claim) break;
      metrics.claimed++;
      let completion = await this.synchronize(claim, metrics);
      if (completion.outcome !== 'SYNCED')
        completion = { ...completion, code: safeCode(completion.code) };
      if (completion.outcome === 'RETRY') metrics.retried++;
      if (completion.outcome === 'FAILED') metrics.failed++;
      await this.repository.complete({
        claim,
        owner: this.options.owner,
        now: this.now(),
        completion,
      });
    }
    return metrics;
  }

  private async synchronize(
    claim: ClaimedWalletCardSync,
    metrics: WalletCardSyncPollMetrics,
  ): Promise<WalletCardSyncCompletion> {
    const provider = this.providers.get(claim.provider);
    if (!provider) return { outcome: 'FAILED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' };

    let content: WalletCardContent;
    let cardRevoked: boolean;
    try {
      const source = await this.repository.loadSource(claim, this.now());
      if (!source) return { outcome: 'FAILED', code: 'WALLET_CARD_SOURCE_MISSING' };
      content = buildWalletCardContent(source);
      cardRevoked = source.cardRevoked;
    } catch {
      return this.retry(claim, 'WALLET_CARD_SOURCE_UNAVAILABLE');
    }

    if (content.withdrawalCode !== null && this.options.rewardReminders) {
      try {
        // Idempotent : une seule relance par cycle de code de retrait, même si la carte est
        // synchronisée plusieurs fois.
        await this.options.rewardReminders.enqueueRewardReady({
          walletCardId: claim.walletCardId,
          provider: claim.provider,
          now: this.now(),
        });
      } catch {
        // La relance est un plus : elle ne bloque jamais la mise à jour de la carte.
      }
    }

    // Une carte annulée ne change plus chez le fournisseur : les visites suivantes de la même
    // Membership ne doivent pas l'annuler à nouveau (appels Passinstance inutiles, FID-99).
    const stateHash = cardRevoked ? REVOKED_CARD_STATE_HASH : walletCardContentHash(content);
    if (stateHash === claim.syncedStateHash) {
      metrics.unchanged++;
      return { outcome: 'SYNCED', stateHash };
    }

    let result: WalletCardUpsertResult;
    try {
      result = await provider.upsert({ content, revision: claim.dirtyVersion });
    } catch {
      result = { outcome: 'UNKNOWN', code: 'WALLET_TRANSPORT_FAILED' };
    }
    if (result.outcome === 'APPLIED') {
      metrics.synced++;
      return { outcome: 'SYNCED', stateHash };
    }
    // Une mise à jour est idempotente (même révision, même contenu) : un résultat inconnu se
    // rejoue sans risque.
    if (result.outcome === 'UNKNOWN' || result.retryable) return this.retry(claim, result.code);
    return { outcome: 'FAILED', code: result.code };
  }

  private retry(claim: ClaimedWalletCardSync, code: string): WalletCardSyncCompletion {
    if (claim.attemptCount + 1 >= maximumWalletCardSyncAttempts) return { outcome: 'FAILED', code };
    return {
      outcome: 'RETRY',
      code,
      retryAt: new Date(this.now().getTime() + walletCardSyncRetryDelayMs(claim.attemptCount)),
    };
  }
}
