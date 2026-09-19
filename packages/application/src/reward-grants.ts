import {
  RewardGrantError,
  type GrantRewardCommand,
  type RewardGrantGateway,
  type RewardGrantPage,
} from '@fideleo/domain';

export class GrantReward {
  constructor(private readonly gateway: RewardGrantGateway) {}

  execute(command: GrantRewardCommand) {
    return this.gateway.grant(command);
  }
}

export class ListCustomerRewardGrants {
  constructor(
    private readonly gateway: RewardGrantGateway,
    private readonly now: () => Date,
  ) {}

  execute(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: { grantedAt: Date; id: string } | null },
  ): Promise<RewardGrantPage> {
    return this.gateway.listCustomer(customerId, membershipId, { ...page, now: this.now() });
  }
}

export function decodeRewardGrantCursor(
  value: string | undefined,
): { grantedAt: Date; id: string } | null {
  if (value === undefined) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('grantedAt' in decoded) ||
      typeof decoded.grantedAt !== 'string' ||
      !('id' in decoded) ||
      typeof decoded.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        decoded.id,
      )
    ) {
      throw new Error();
    }
    const grantedAt = new Date(decoded.grantedAt);
    if (Number.isNaN(grantedAt.getTime()) || grantedAt.toISOString() !== decoded.grantedAt) {
      throw new Error();
    }
    return { grantedAt, id: decoded.id };
  } catch {
    throw new RewardGrantError('REWARD_GRANT_INVALID', 'Reward grant cursor is invalid.');
  }
}
