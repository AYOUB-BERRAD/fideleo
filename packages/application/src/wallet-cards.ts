import {
  encodeWalletCardCode,
  isWalletCardCode,
  WalletCardAccessError,
  type Customer,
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
}

export function hashWalletCardCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

export interface IssuedWalletCard {
  code: string;
  tenantId: string;
  revision: bigint;
  issuedAt: Date;
}

/** Émet (ou renouvelle) le code de carte d'une Membership du Customer connecté. */
export class IssueWalletCard {
  constructor(private readonly dependencies: WalletCardDependencies) {}

  async execute(customer: Customer, membershipId: string): Promise<IssuedWalletCard> {
    const issuedAt = this.dependencies.now();
    const code = encodeWalletCardCode((this.dependencies.randomBytes ?? randomBytes)(16));
    const record = await this.dependencies.repository.issue({
      id: this.dependencies.newId(),
      customerId: customer.id,
      membershipId,
      codeHash: hashWalletCardCode(code),
      issuedAt,
    });
    return { code, tenantId: record.tenantId, revision: record.revision, issuedAt };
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
