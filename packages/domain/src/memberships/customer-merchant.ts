import type { MembershipStatus } from './membership';
import type { ProgramMode } from '../loyalty/program';

export interface CustomerMerchantStore {
  id: string;
  name: string;
}

export interface CustomerMerchant {
  tenantId: string;
  name: string;
  programId: string;
  programName: string;
  unit: ProgramMode;
  stores: CustomerMerchantStore[];
  membershipId: string | null;
  membershipStatus: MembershipStatus | null;
}

export interface CustomerMerchantCursor {
  name: string;
  tenantId: string;
}

export interface CustomerMerchantPage {
  items: CustomerMerchant[];
  nextCursor: string | null;
}

export interface CustomerMerchantDirectoryRepository {
  listForCustomer(
    customerId: string,
    page: { limit: number; cursor: CustomerMerchantCursor | null; query: string },
  ): Promise<CustomerMerchantPage>;
}
