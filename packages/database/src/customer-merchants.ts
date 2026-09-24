import {
  type CustomerMerchant,
  type CustomerMerchantDirectoryRepository,
  type CustomerMerchantPage,
  type MembershipStatus,
  type ProgramMode,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withCustomerTransaction } from './tenant-context';

interface CustomerMerchantRow {
  tenant_id: string;
  tenant_name: string;
  program_id: string;
  program_name: string;
  unit: ProgramMode;
  stores: Array<{ storeId: string; name: string }>;
  membership_id: string | null;
  membership_status: MembershipStatus | null;
}

function nextCursor(merchant: CustomerMerchant): string {
  return Buffer.from(
    JSON.stringify({ name: merchant.name.toLowerCase(), tenantId: merchant.tenantId }),
    'utf8',
  ).toString('base64url');
}

export class PostgresCustomerMerchantDirectoryRepository implements CustomerMerchantDirectoryRepository {
  constructor(private readonly pool: Pool) {}

  listForCustomer(
    customerId: string,
    page: {
      limit: number;
      cursor: { name: string; tenantId: string } | null;
      query: string;
    },
  ): Promise<CustomerMerchantPage> {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      const result = await client.query<CustomerMerchantRow>(
        `SELECT * FROM fideleo_list_customer_merchants($1, $2, $3, $4, $5)`,
        [
          customerId,
          page.limit + 1,
          page.cursor?.name ?? null,
          page.cursor?.tenantId ?? null,
          page.query,
        ],
      );
      const merchants = result.rows.map((row) => ({
        tenantId: row.tenant_id,
        name: row.tenant_name,
        programId: row.program_id,
        programName: row.program_name,
        unit: row.unit,
        stores: row.stores.map((store) => ({ id: store.storeId, name: store.name })),
        membershipId: row.membership_id,
        membershipStatus: row.membership_status,
      }));
      const hasNextPage = merchants.length > page.limit;
      const items = merchants.slice(0, page.limit);
      return {
        items,
        nextCursor: hasNextPage && items.length > 0 ? nextCursor(items.at(-1)!) : null,
      };
    });
  }
}
