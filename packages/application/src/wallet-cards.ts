import {
  buildWalletCardContent,
  encodeWalletCardCode,
  isWalletCardCode,
  WalletCardAccessError,
  type Customer,
  type WalletCardContent,
  type WalletCardProvider,
  type WalletCardRepository,
  type WalletCardResolution,
} from '@fideleo/domain';
import { createHash, createHmac, randomBytes } from 'node:crypto';

/** Durée pendant laquelle une lecture de carte en caisse reste utilisable (aligné sur le QR). */
export const WALLET_CARD_RESOLUTION_TTL_MS = 180_000;

export interface WalletCardDependencies {
  repository: WalletCardRepository;
  newId: () => string;
  now: () => Date;
  randomBytes?: (size: number) => Uint8Array;
  /**
   * Secret serveur dont dérive le code de chaque carte (ADR-014 §10). Présent, il permet de
   * redonner la même carte au client ; absent, le code est aléatoire et chaque demande renouvelle.
   */
  codeSecret?: string | undefined;
  /** Google Wallet, seulement si configuré (sinon aucun lien n'est proposé). */
  googleWallet?: WalletCardProvider | null;
  /** Apple Wallet via Passinstance (FID-91), seulement si configuré. */
  appleWallet?: WalletCardProvider | null;
}

/** Empreinte stable de l'affichage : une carte inchangée n'est pas renvoyée au fournisseur. */
export function walletCardContentHash(content: WalletCardContent): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function hashWalletCardCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

/** Code propre à une carte, recalculable par le serveur seul : la base ne garde que son hachage. */
export function deriveWalletCardCode(secret: string, walletCardId: string): string {
  const digest = createHmac('sha256', secret)
    .update(`fideleo-wallet-card-v1:${walletCardId.toLowerCase()}`, 'utf8')
    .digest();
  return encodeWalletCardCode(digest.subarray(0, 16));
}

export interface IssuedWalletCard {
  code: string;
  tenantId: string;
  revision: bigint;
  issuedAt: Date;
  /** Lien « Ajouter à Google Wallet », ou null si Google Wallet n'est pas configuré. */
  googleWalletSaveUrl: string | null;
  /** Lien « Ajouter à Apple Wallet », ou null si Apple Wallet n'est pas configuré (FID-91). */
  appleWalletSaveUrl: string | null;
}

interface CardRecord {
  walletCardId: string;
  tenantId: string;
  revision: bigint;
  issuedAt: Date;
  code: string;
}

/**
 * Donne la carte d'une Membership au Customer connecté. Une carte active est redonnée telle quelle,
 * pour que rescanner l'affiche n'annule pas celle du téléphone ; sinon une carte est émise.
 */
export class IssueWalletCard {
  constructor(private readonly dependencies: WalletCardDependencies) {}

  async execute(customer: Customer, membershipId: string): Promise<IssuedWalletCard> {
    const now = this.dependencies.now();
    const record =
      (await this.reuse(customer, membershipId)) ?? (await this.issue(customer, membershipId, now));
    const { code } = record;
    const card = {
      customer,
      walletCardId: record.walletCardId,
      tenantId: record.tenantId,
      code,
      now,
    };
    const googleWalletSaveUrl = await this.walletLink(this.dependencies.googleWallet, card);
    // Un fournisseur en panne ne prive pas le client de l'autre lien ni de son code.
    const appleWalletSaveUrl = await this.walletLink(this.dependencies.appleWallet, card).catch(
      () => null,
    );
    return {
      code,
      tenantId: record.tenantId,
      revision: record.revision,
      issuedAt: record.issuedAt,
      googleWalletSaveUrl,
      appleWalletSaveUrl,
    };
  }

  /** Une carte émise avant ce secret, ou avec un ancien secret, ne correspond pas : elle est renouvelée. */
  private async reuse(customer: Customer, membershipId: string): Promise<CardRecord | null> {
    const { codeSecret } = this.dependencies;
    if (!codeSecret) return null;
    const active = await this.dependencies.repository.findActive({
      customerId: customer.id,
      membershipId,
    });
    if (!active) return null;
    const code = deriveWalletCardCode(codeSecret, active.id);
    if (hashWalletCardCode(code) !== active.codeHash) return null;
    return {
      walletCardId: active.id,
      tenantId: active.tenantId,
      revision: active.revision,
      issuedAt: active.issuedAt,
      code,
    };
  }

  private async issue(
    customer: Customer,
    membershipId: string,
    issuedAt: Date,
  ): Promise<CardRecord> {
    const walletCardId = this.dependencies.newId();
    const code = this.dependencies.codeSecret
      ? deriveWalletCardCode(this.dependencies.codeSecret, walletCardId)
      : encodeWalletCardCode((this.dependencies.randomBytes ?? randomBytes)(16));
    const record = await this.dependencies.repository.issue({
      id: walletCardId,
      customerId: customer.id,
      membershipId,
      codeHash: hashWalletCardCode(code),
      issuedAt,
    });
    return { walletCardId, code, issuedAt, ...record };
  }

  /**
   * La carte est d'abord inscrite dans la file comme déjà synchronisée, puis son état est lu et mis
   * dans le lien avec le QR. Tout changement postérieur à l'inscription est donc marqué par les
   * déclencheurs PostgreSQL et envoyé au fournisseur, même s'il survient pendant la lecture.
   */
  private async walletLink(
    provider: WalletCardProvider | null | undefined,
    input: {
      customer: Customer;
      walletCardId: string;
      tenantId: string;
      code: string;
      now: Date;
    },
  ): Promise<string | null> {
    if (!provider) return null;
    await this.dependencies.repository.registerSync({
      customerId: input.customer.id,
      walletCardId: input.walletCardId,
      provider: provider.kind,
      registeredAt: input.now,
      startSynced: true,
    });
    const source = await this.dependencies.repository.loadSource({
      tenantId: input.tenantId,
      walletCardId: input.walletCardId,
      now: input.now,
    });
    if (!source) return null;
    const link = await provider.saveLink({
      content: buildWalletCardContent({ ...source, cardCode: input.code }),
      revision: 1n,
    });
    return link.outcome === 'READY' ? link.url : null;
  }
}

/** Révoque la carte active (perte, partage). Le client peut ensuite en émettre une nouvelle. */
export class RevokeWalletCards {
  constructor(private readonly dependencies: Pick<WalletCardDependencies, 'repository' | 'now'>) {}

  execute(customer: Customer, membershipId: string): Promise<number> {
    return this.dependencies.repository.revoke({
      customerId: customer.id,
      membershipId,
      revokedAt: this.dependencies.now(),
    });
  }
}

/** Lit un code de carte en caisse et renvoie la Membership du commerce courant. */
export class ResolveWalletCard {
  constructor(private readonly dependencies: WalletCardDependencies) {}

  async execute(input: {
    code: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
  }): Promise<WalletCardResolution> {
    const code = input.code.trim().toUpperCase();
    if (!isWalletCardCode(code))
      throw new WalletCardAccessError('WALLET_CARD_CODE_INVALID', 'The card code is invalid.');
    const now = this.dependencies.now();
    const resolution = await this.dependencies.repository.resolve({
      codeHash: hashWalletCardCode(code),
      tenantId: input.tenantId,
      storeId: input.storeId,
      staffMembershipId: input.staffMembershipId,
      resolutionId: this.dependencies.newId(),
      now,
      expiresAt: new Date(now.getTime() + WALLET_CARD_RESOLUTION_TTL_MS),
    });
    if (!resolution)
      throw new WalletCardAccessError('WALLET_CARD_CODE_INVALID', 'The card code is invalid.');
    return resolution;
  }
}
