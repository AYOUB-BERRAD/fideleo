import {
  MembershipError,
  type Customer,
  type CustomerMerchantCursor,
  type CustomerMerchantDirectoryRepository,
  type CustomerMerchantPage,
} from '@fideleo/domain';

export class ListCustomerMerchants {
  constructor(private readonly repository: CustomerMerchantDirectoryRepository) {}

  execute(
    customer: Customer,
    page: { limit: number; cursor: CustomerMerchantCursor | null; query: string },
  ): Promise<CustomerMerchantPage> {
    if (customer.status !== 'ACTIVE') {
      throw new MembershipError(
        'MEMBERSHIP_JOIN_UNAVAILABLE',
        'A closed Customer cannot discover merchants.',
      );
    }
    return this.repository.listForCustomer(customer.id, page);
  }
}

export function decodeCustomerMerchantCursor(
  value: string | undefined,
): CustomerMerchantCursor | null {
  if (value === undefined) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      !('name' in decoded) ||
      typeof decoded.name !== 'string' ||
      !('tenantId' in decoded) ||
      typeof decoded.tenantId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        decoded.tenantId,
      )
    ) {
      throw new Error();
    }
    return { name: decoded.name, tenantId: decoded.tenantId };
  } catch {
    throw new MembershipError('MEMBERSHIP_INVALID', 'Merchant directory cursor is invalid.');
  }
}
