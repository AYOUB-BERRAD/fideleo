import { GetCustomerLoyalty } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import { parseCustomerLoyaltyHistoryQuery, type CustomerLoyaltyResponse } from '@fideleo/contracts';
import { PostgresCustomerLoyaltyHistoryRepository } from '@fideleo/database';
import {
  CustomerError,
  CustomerLoyaltyHistoryError,
  type CustomerLoyaltyHistorySource,
  type CustomerLoyaltyView,
} from '@fideleo/domain';
import {
  Controller,
  Get,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Query,
} from '@nestjs/common';
import { Pool } from 'pg';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

export interface CustomerLoyaltyOperations {
  get: GetCustomerLoyalty['execute'];
}

@Injectable()
export class CustomerLoyaltyDependencies implements CustomerLoyaltyOperations, OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly operation = new GetCustomerLoyalty(
    new PostgresCustomerLoyaltyHistoryRepository(this.pool),
  );

  get: CustomerLoyaltyOperations['get'] = (customerId, membershipId, page) =>
    this.operation.execute(customerId, membershipId, page);

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function sourceResponse(source: CustomerLoyaltyHistorySource) {
  switch (source.kind) {
    case 'ACTIVITY':
      return {
        ...source,
        activityOccurredAt: source.activityOccurredAt.toISOString(),
        originalQuantity: source.originalQuantity.toString(),
      };
    case 'ADJUSTMENT':
      return {
        ...source,
        activityOccurredAt: source.activityOccurredAt.toISOString(),
        originalQuantity: source.originalQuantity.toString(),
      };
    default:
      return source;
  }
}

function response(view: CustomerLoyaltyView): CustomerLoyaltyResponse {
  return {
    membershipId: view.membershipId,
    membershipStatus: view.membershipStatus,
    programName: view.programName,
    programStatus: view.programStatus,
    unit: view.unit,
    balance: view.balance.toString(),
    available: view.available.toString(),
    debt: view.debt.toString(),
    activeHolds: view.activeHolds.toString(),
    asOf: view.asOf.toISOString(),
    history: {
      items: view.history.items.map((entry) => ({
        ledgerEntryId: entry.ledgerEntryId,
        entryKind: entry.entryKind,
        quantity: entry.quantity.toString(),
        occurredAt: entry.occurredAt.toISOString(),
        recordedAt: entry.recordedAt.toISOString(),
        source: sourceResponse(entry.source),
      })),
      nextCursor: view.history.nextCursor,
    },
  };
}

@Controller('me/memberships/:membershipId/loyalty')
@RequireSessionAudience('customer')
export class CustomerLoyaltyController {
  constructor(
    @Inject(CustomerLoyaltyDependencies) private readonly loyalty: CustomerLoyaltyOperations,
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}

  @Get()
  async get(
    @Param('membershipId') membershipId: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerLoyaltyResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(membershipId)) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'membershipId must be a UUID.',
        currentRequestId,
        [{ path: 'membershipId', code: 'INVALID_UUID' }],
      );
    }
    let page;
    try {
      page = parseCustomerLoyaltyHistoryQuery(query);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Loyalty history pagination is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      return response(await this.loyalty.get(customer.id, membershipId, page));
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof CustomerError) {
        return mapAccessError(error, currentRequestId);
      }
      if (error instanceof CustomerLoyaltyHistoryError) {
        const status =
          error.code === 'CUSTOMER_LOYALTY_NOT_FOUND'
            ? 404
            : error.code === 'CUSTOMER_LOYALTY_PROGRAM_UNAVAILABLE'
              ? 409
              : 422;
        throw problem(
          status,
          error.code,
          'Loyalty request rejected',
          error.message,
          currentRequestId,
        );
      }
      throw error;
    }
  }
}
