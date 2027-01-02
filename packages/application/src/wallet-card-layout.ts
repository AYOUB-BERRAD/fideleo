import { walletCardImageUrl } from '@fideleo/contracts';
import { walletCardLabels, type WalletCardContent } from '@fideleo/domain';

/** Mise en page commune aux cartes Apple et Google (FID-114, ADR-026). */
interface Texts {
  fr: string;
  ar: string;
  ary: string;
}
export interface WalletCardSlot {
  label: Texts;
  value: Texts;
}

const same = (value: string): Texts => ({ fr: value, ar: value, ary: value });

/** « 4 / 10 » en mode tampons, le solde seul sinon. */
export function walletCardBalance(content: WalletCardContent): string {
  return content.stamps
    ? `${content.balanceValue} / ${content.stamps.total}`
    : content.balanceValue;
}

/**
 * Deux textes sous le bandeau : la récompense, puis ce qu'il reste à gagner. Quand la récompense est
 * prête, le code de retrait prend la seconde place ; il n'apparaît jamais avant.
 */
export function walletCardSlots(content: WalletCardContent): {
  reward: WalletCardSlot | null;
  extra: WalletCardSlot | null;
} {
  const { reward } = content;
  if (!reward) return { reward: null, extra: null };
  const unit = content.mode === 'VISITS' ? 'tampon' : 'point';
  return {
    reward: {
      label: reward.ready ? walletCardLabels.rewardReady : walletCardLabels.nextReward,
      value: same(reward.name),
    },
    extra: reward.ready
      ? content.withdrawalCode
        ? { label: walletCardLabels.withdrawalCode, value: same(content.withdrawalCode) }
        : null
      : {
          label: walletCardLabels.missing,
          value: {
            ...same(reward.missingUnits),
            fr: `${reward.missingUnits} ${unit}${reward.missingOne ? '' : 's'}`,
          },
        },
  };
}

export interface WalletCardImages {
  /** Logo ou nom du commerce, en haut de la carte Apple. */
  brand: string;
  /** Pastille : logo Google, icône Apple. */
  badge: string;
  /** Bandeau Apple (375 × 144). */
  strip: string;
  /** Bandeau Google, plus bas et plus large. */
  hero: string;
}

export function walletCardImages(
  origin: string | null,
  content: WalletCardContent,
): WalletCardImages | null {
  if (!origin) return null;
  const url = (name: string) =>
    walletCardImageUrl(origin, content.tenantId, content.designVersion, name);
  const { stamps } = content;
  return {
    brand: url('nom'),
    badge: url('pastille'),
    strip: url(stamps ? `tampons-${stamps.filled}-${stamps.total}` : 'motif'),
    hero: url(stamps ? `tampons-large-${stamps.filled}-${stamps.total}` : 'motif-large'),
  };
}
