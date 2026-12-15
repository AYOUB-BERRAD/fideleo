import type { WalletCardProviderKind, WalletCardSource } from './loyalty-card';

/**
 * Synchronisation des cartes Wallet chez les fournisseurs (FID-78 étape 3, ADR-014 §6).
 *
 * PostgreSQL fait foi : un déclencheur marque la carte « à synchroniser » à chaque changement de
 * solde, de réservation, de statut de Membership ou de révocation. Le worker relit l'état complet,
 * calcule une empreinte et n'appelle le fournisseur que si l'affichage a changé.
 */

export interface ClaimedWalletCardSync {
  walletCardId: string;
  provider: WalletCardProviderKind;
  tenantId: string;
  /** Compteur de changements lu au moment du claim (garde contre une perte de mise à jour). */
  dirtyVersion: bigint;
  attemptCount: number;
  syncedStateHash: string | null;
}

export type WalletCardSyncCompletion =
  | { outcome: 'SYNCED'; stateHash: string }
  | { outcome: 'RETRY'; code: string; retryAt: Date }
  | { outcome: 'FAILED'; code: string };

export interface WalletCardSyncRepository {
  claimDue(input: {
    owner: string;
    now: Date;
    leaseMs: number;
    limit: number;
  }): Promise<ClaimedWalletCardSync[]>;
  /** État affichable de la carte (sans code), ou null si la carte n'existe plus. */
  loadSource(claim: ClaimedWalletCardSync, now: Date): Promise<WalletCardSource | null>;
  complete(input: {
    claim: ClaimedWalletCardSync;
    owner: string;
    now: Date;
    completion: WalletCardSyncCompletion;
  }): Promise<void>;
}

/** Nombre maximal de tentatives avant abandon (FAILED) d'une synchronisation en erreur. */
export const maximumWalletCardSyncAttempts = 12;

/** Délai exponentiel borné : 30 s, 1 min, 2 min… jusqu'à 6 h. */
export function walletCardSyncRetryDelayMs(attemptCount: number): number {
  const exponent = Math.max(0, Math.min(attemptCount, 20));
  return Math.min(30_000 * 2 ** exponent, 6 * 60 * 60 * 1000);
}
