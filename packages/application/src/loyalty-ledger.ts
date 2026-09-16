import {
  createLedgerEntry,
  createLoyaltyAccount,
  LoyaltyLedgerError,
  type LoyaltyAccount,
  type LoyaltyEntryKind,
  type LoyaltyLedgerRepository,
  type LoyaltyPostingResult,
  type LoyaltyProjectionRebuilder,
  type LoyaltyUnit,
} from '@fideleo/domain';

export interface LoyaltyLedgerDependencies {
  repository: LoyaltyLedgerRepository;
  newId: () => string;
  now: () => Date;
}

export interface EnsureLoyaltyAccountCommand {
  tenantId: string;
  membershipId: string;
  programId: string;
  unit: LoyaltyUnit;
}

export interface PostLoyaltyEntryCommand {
  tenantId: string;
  accountId: string;
  entryKind: LoyaltyEntryKind;
  quantity: bigint;
  sourceKey: string;
  occurredAt: Date;
}

export class EnsureLoyaltyAccount {
  constructor(private readonly dependencies: LoyaltyLedgerDependencies) {}

  execute(command: EnsureLoyaltyAccountCommand): Promise<LoyaltyAccount> {
    return this.dependencies.repository.transaction(command.tenantId, (transaction) => {
      const candidate = createLoyaltyAccount({
        ...command,
        id: this.dependencies.newId(),
        now: this.dependencies.now(),
      });
      return transaction.ensureAccount({ candidate });
    });
  }
}

export class GetLoyaltyAccount {
  constructor(private readonly dependencies: LoyaltyLedgerDependencies) {}

  execute(tenantId: string, accountId: string): Promise<LoyaltyAccount> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const account = await transaction.findAccount(accountId);
      if (!account) {
        throw new LoyaltyLedgerError('LOYALTY_ACCOUNT_NOT_FOUND', 'Loyalty account was not found.');
      }
      return account;
    });
  }
}

export class PostLoyaltyEntry {
  constructor(private readonly dependencies: LoyaltyLedgerDependencies) {}

  execute(command: PostLoyaltyEntryCommand): Promise<LoyaltyPostingResult> {
    return this.dependencies.repository.transaction(command.tenantId, (transaction) => {
      const recordedAt = this.dependencies.now();
      const entry = createLedgerEntry({
        ...command,
        id: this.dependencies.newId(),
        recordedAt,
      });
      return transaction.postEntry(entry);
    });
  }
}

export class RebuildLoyaltyAccountProjection {
  constructor(
    private readonly rebuilder: LoyaltyProjectionRebuilder,
    private readonly now: () => Date,
  ) {}

  execute(tenantId: string, accountId: string): Promise<LoyaltyAccount> {
    return this.rebuilder.rebuild(tenantId, accountId, this.now());
  }
}
