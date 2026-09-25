import {
  RewardError,
  type ArchiveRewardCommand,
  type CreateRewardCommand,
  type CreateOnboardingRewardCommand,
  type CreateRewardDraftCommand,
  type CustomerRewardCatalogItem,
  type PublishRewardDraftCommand,
  type RewardCatalogGateway,
  type RewardCatalogOptions,
  type RewardCursor,
  type RewardPage,
  type RewardSnapshot,
  type UpdateRewardDraftCommand,
  type UpdateRewardStockCommand,
} from '@fideleo/domain';

export class CreateRewardCatalogItem {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: CreateRewardCommand) {
    return this.gateway.create(command);
  }
}

export class CreateOnboardingRewardCatalogItem {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: CreateOnboardingRewardCommand) {
    return this.gateway.createOnboarding(command);
  }
}

export class CreateRewardVersionDraft {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: CreateRewardDraftCommand) {
    return this.gateway.createDraft(command);
  }
}

export class UpdateRewardVersionDraft {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: UpdateRewardDraftCommand) {
    return this.gateway.updateDraft(command);
  }
}

export class PublishRewardVersionDraft {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: PublishRewardDraftCommand) {
    return this.gateway.publish(command);
  }
}

export class UpdateRewardStoreStock {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: UpdateRewardStockCommand) {
    return this.gateway.updateStock(command);
  }
}

export class ArchiveRewardCatalogItem {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(command: ArchiveRewardCommand) {
    return this.gateway.archive(command);
  }
}

export class GetBusinessReward {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  async execute(tenantId: string, rewardId: string): Promise<RewardSnapshot> {
    const result = await this.gateway.getBusiness(tenantId, rewardId);
    if (!result) throw new RewardError('REWARD_NOT_FOUND', 'Reward was not found.');
    return result;
  }
}

export class ListBusinessRewards {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(
    tenantId: string,
    page: { limit: number; cursor: RewardCursor | null },
  ): Promise<RewardPage<RewardSnapshot>> {
    return this.gateway.listBusiness(tenantId, page);
  }
}

export class ListRewardCatalogOptions {
  constructor(private readonly gateway: RewardCatalogGateway) {}

  execute(tenantId: string): Promise<RewardCatalogOptions> {
    return this.gateway.listOptions(tenantId);
  }
}

export class ListCustomerRewards {
  constructor(
    private readonly gateway: RewardCatalogGateway,
    private readonly now: () => Date,
  ) {}

  execute(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: RewardCursor | null },
  ): Promise<RewardPage<CustomerRewardCatalogItem>> {
    return this.gateway.listCustomer(customerId, membershipId, { ...page, now: this.now() });
  }
}

export function decodeRewardCursor(value: string | undefined): RewardCursor | null {
  if (value === undefined) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('createdAt' in decoded) ||
      typeof decoded.createdAt !== 'string' ||
      !('id' in decoded) ||
      typeof decoded.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        decoded.id,
      )
    ) {
      throw new Error();
    }
    const createdAt = new Date(decoded.createdAt);
    if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== decoded.createdAt) {
      throw new Error();
    }
    return { createdAt, id: decoded.id };
  } catch {
    throw new RewardError('REWARD_INVALID', 'Reward cursor is invalid.');
  }
}
