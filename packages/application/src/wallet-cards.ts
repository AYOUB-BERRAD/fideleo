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
import { createHash, randomBytes } from 'node:crypto';

/** Durée pendant laquelle une lecture de carte en caisse reste utilisable (aligné sur le QR). */
export const WALLET_CARD_RESOLUTION_TTL_MS = 180_000;

export interface WalletCardDependencies {
  repository: WalletCardRepository;
  newId: () => string;
  now: () => Date;
  randomBytes?: (size: number) => Uint8Array;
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

/** Émet (ou renouvelle) le code de carte d'une Membership du Customer connecté. */
export class IssueWalletCard {
  constructor(private readonly dependencies: WalletCardDependencies) {}

  async execute(customer: Customer, membershipId: string): Promise<IssuedWalletCard> {
    const issuedAt = this.dependencies.now();
    const code = encodeWalletCardCode((this.dependencies.randomBytes ?? randomBytes)(16));
    const walletCardId = this.dependencies.newId();
    const record = await this.dependencies.repository.issue({
      id: walletCardId,
      customerId: customer.id,
      membershipId,
      codeHash: hashWalletCardCode(code),
      issuedAt,
    });
    const card = { customer, walletCardId, tenantId: record.tenantId, code, issuedAt };
    const googleWalletSaveUrl = await this.walletLink(this.dependencies.googleWallet, card);
    // Un fournisseur en panne ne prive pas le client de l'autre lien ni de son code.
    const appleWalletSaveUrl = await this.walletLink(this.dependencies.appleWallet, card).catch(
      () => null,
    );
    return {
      code,
      tenantId: record.tenantId,
      revision: record.revision,
      issuedAt,
      googleWalletSaveUrl,
      appleWalletSaveUrl,
    };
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
      issuedAt: Date;
    },
  ): Promise<string | null> {
    if (!provider) return null;
    await this.dependencies.repository.registerSync({
      customerId: input.customer.id,
      walletCardId: input.walletCardId,
      provider: provider.kind,
      registeredAt: input.issuedAt,
      startSynced: true,
    });
    const source = await this.dependencies.repository.loadSource({
      tenantId: input.tenantId,
      walletCardId: input.walletCardId,
      now: input.issuedAt,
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
