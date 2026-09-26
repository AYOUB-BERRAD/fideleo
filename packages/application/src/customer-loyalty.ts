import {
  CustomerLoyaltyHistoryError,
  TierError,
  type CustomerLoyaltyHistoryRepository,
  type CustomerLoyaltyView,
  type TierGateway,
} from '@fideleo/domain';

export class GetCustomerLoyalty {
  constructor(
    private readonly repository: CustomerLoyaltyHistoryRepository,
    private readonly tiers: TierGateway,
  ) {}

  async execute(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor?: string },
  ): Promise<CustomerLoyaltyView> {
    const loyalty = await this.repository.get(customerId, membershipId, {
      limit: page.limit,
      cursor: decodeCustomerLoyaltyCursor(page.cursor),
    });
    let tier;
    try {
      tier = await this.tiers.getCustomer(customerId, membershipId, loyalty.asOf);
    } catch (error) {
      if (error instanceof TierError) {
        throw new CustomerLoyaltyHistoryError(
          error.code === 'TIER_MEMBERSHIP_NOT_FOUND'
            ? 'CUSTOMER_LOYALTY_NOT_FOUND'
            : 'CUSTOMER_LOYALTY_PROGRAM_UNAVAILABLE',
          error.message,
        );
      }
      throw error;
    }
    return { ...loyalty, tier };
  }
}

export function encodeCustomerLoyaltyCursor(value: {
  occurredAt: Date;
  ledgerEntryId: string;
}): string {
  return Buffer.from(
    JSON.stringify({
      occurredAt: value.occurredAt.toISOString(),
      ledgerEntryId: value.ledgerEntryId,
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeCustomerLoyaltyCursor(
  value: string | undefined,
): { occurredAt: Date; ledgerEntryId: string } | null {
  if (value === undefined) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('occurredAt' in decoded) ||
      typeof decoded.occurredAt !== 'string' ||
      !('ledgerEntryId' in decoded) ||
      typeof decoded.ledgerEntryId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        decoded.ledgerEntryId,
      )
    ) {
      throw new Error();
    }
    const occurredAt = new Date(decoded.occurredAt);
    if (Number.isNaN(occurredAt.getTime()) || occurredAt.toISOString() !== decoded.occurredAt) {
      throw new Error();
    }
    return { occurredAt, ledgerEntryId: decoded.ledgerEntryId };
  } catch {
    throw new CustomerLoyaltyHistoryError(
      'CUSTOMER_LOYALTY_INVALID',
      'Loyalty history cursor is invalid.',
    );
  }
}
