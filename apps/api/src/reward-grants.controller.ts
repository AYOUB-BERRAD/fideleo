import { decodeRewardGrantCursor, ListCustomerRewardGrants } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseRewardGrantListQuery,
  type CustomerRewardGrantListResponse,
} from '@fideleo/contracts';
import { PostgresRewardGrantGateway } from '@fideleo/database';
import { CustomerError, RewardGrantError, type CustomerRewardGrant } from '@fideleo/domain';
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

export interface RewardGrantOperations {
  listCustomer: ListCustomerRewardGrants['execute'];
}

@Injectable()
export class RewardGrantDependencies implements RewardGrantOperations, OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly operation = new ListCustomerRewardGrants(
    new PostgresRewardGrantGateway(this.pool),
    () => new Date(),
  );

  listCustomer: RewardGrantOperations['listCustomer'] = (customerId, membershipId, page) =>
    this.operation.execute(customerId, membershipId, page);

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function response(item: CustomerRewardGrant) {
  return {
    grantId: item.grant.id,
    rewardId: item.rewardId,
    rewardVersionId: item.grant.rewardVersionId,
    rewardVersion: item.rewardVersion,
    name: item.rewardName,
    description: item.description,
    unit: item.unit,
    costUnits: item.costUnits.toString(),
    conditions: item.conditions,
    grantedAt: item.grant.grantedAt.toISOString(),
    expiresAt: item.grant.expiresAt?.toISOString() ?? null,
    validity: item.validity,
    revoked: item.revoked,
    consumed: item.consumed,
  };
}

@Controller('me/memberships/:membershipId/reward-grants')
@RequireSessionAudience('customer')
export class CustomerRewardGrantsController {
  constructor(
    @Inject(RewardGrantDependencies) private readonly grants: RewardGrantOperations,
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}

  @Get()
  async list(
    @Param('membershipId') membershipIdValue: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerRewardGrantListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(membershipIdValue)) {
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
      page = parseRewardGrantListQuery(query);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Reward grant pagination is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      const result = await this.grants.listCustomer(customer.id, membershipIdValue, {
        limit: page.limit,
        cursor: decodeRewardGrantCursor(page.cursor),
      });
      return { items: result.items.map(response), nextCursor: result.nextCursor };
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof CustomerError) {
        return mapAccessError(error, currentRequestId);
      }
      if (error instanceof RewardGrantError) {
        const status = error.code === 'REWARD_GRANT_NOT_FOUND' ? 404 : 422;
        throw problem(
          status,
          error.code,
          status === 404 ? 'Reward grants not found' : 'Reward grant request rejected',
          error.message,
          currentRequestId,
        );
      }
      throw error;
    }
  }
}
