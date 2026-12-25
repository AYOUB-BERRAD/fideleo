import { decodeCustomerMerchantCursor, ListCustomerMerchants } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCustomerMerchantDirectoryQuery,
  type CustomerMerchantListResponse,
} from '@fideleo/contracts';
import { PostgresCustomerMerchantDirectoryRepository } from '@fideleo/database';
import {
  MembershipError,
  StaffAccessError,
  type Customer,
  type CustomerMerchantPage,
} from '@fideleo/domain';
import {
  Controller,
  Get,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Query,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  CurrentIdentity,
  AuthenticationError,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

export interface CustomerMerchantOperations {
  list(
    customer: Customer,
    page: { limit: number; cursor?: string; query: string },
  ): Promise<CustomerMerchantPage>;
}

@Injectable()
export class CustomerMerchantDependencies implements CustomerMerchantOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly listMerchants: ListCustomerMerchants;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    this.listMerchants = new ListCustomerMerchants(
      new PostgresCustomerMerchantDirectoryRepository(this.pool),
    );
  }

  list(
    customer: Customer,
    page: { limit: number; cursor?: string; query: string },
  ): Promise<CustomerMerchantPage> {
    return this.listMerchants.execute(customer, {
      limit: page.limit,
      cursor: decodeCustomerMerchantCursor(page.cursor),
      query: page.query,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('me/merchants')
@RequireSessionAudience('customer')
export class CustomerMerchantsController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(CustomerMerchantDependencies) private readonly merchants: CustomerMerchantOperations,
  ) {}

  @Get()
  async list(
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerMerchantListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let page;
    try {
      page = parseCustomerMerchantDirectoryQuery(query);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Merchant discovery pagination or search is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }

    try {
      const result = await this.merchants.list(await this.customers.current(identity), page);
      return {
        items: result.items.map((merchant) => ({
          tenantId: merchant.tenantId,
          name: merchant.name,
          programId: merchant.programId,
          programName: merchant.programName,
          unit: merchant.unit,
          stores: merchant.stores.map((store) => ({ storeId: store.id, name: store.name })),
          membershipId: merchant.membershipId,
          membershipStatus: merchant.membershipStatus,
        })),
        nextCursor: result.nextCursor,
      };
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof StaffAccessError) {
        return mapAccessError(error, currentRequestId);
      }
      if (error instanceof MembershipError) {
        throw problem(
          error.code === 'MEMBERSHIP_INVALID' ? 422 : 409,
          error.code,
          'Merchant discovery rejected',
          error.message,
          currentRequestId,
        );
      }
      throw error;
    }
  }
}
