import {
  CancelRedemption,
  decodeRedemptionCursor,
  GetCustomerRedemption,
  ListCustomerRedemptions,
  ReserveReward,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCreateRedemptionRequest,
  parseRedemptionListQuery,
  type CustomerRedemptionListResponse,
  type CustomerRedemptionResponse,
} from '@fideleo/contracts';
import { AsyncReliabilityError, PostgresRedemptionGateway } from '@fideleo/database';
import { CustomerError, RedemptionError, type CustomerRedemption } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Post,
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

export interface RedemptionOperations {
  reserve: ReserveReward['execute'];
  cancel: CancelRedemption['execute'];
  get: GetCustomerRedemption['execute'];
  list: ListCustomerRedemptions['execute'];
}

@Injectable()
export class RedemptionDependencies implements RedemptionOperations, OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly gateway = new PostgresRedemptionGateway(this.pool);
  private readonly reserveOperation = new ReserveReward(this.gateway);
  private readonly cancelOperation = new CancelRedemption(this.gateway);
  private readonly getOperation = new GetCustomerRedemption(this.gateway);
  private readonly listOperation = new ListCustomerRedemptions(this.gateway);
  reserve: RedemptionOperations['reserve'] = (command) => this.reserveOperation.execute(command);
  cancel: RedemptionOperations['cancel'] = (command) => this.cancelOperation.execute(command);
  get: RedemptionOperations['get'] = (customerId, membershipId, id) =>
    this.getOperation.execute(customerId, membershipId, id);
  list: RedemptionOperations['list'] = (customerId, membershipId, page) =>
    this.listOperation.execute(customerId, membershipId, page);
  async onModuleDestroy() {
    await this.pool.end();
  }
}

function response(item: CustomerRedemption): CustomerRedemptionResponse {
  return {
    redemptionId: item.id,
    intentKey: item.intentKey,
    rewardId: item.rewardId,
    rewardVersionId: item.rewardVersionId,
    rewardVersion: item.rewardVersion,
    rewardName: item.rewardName,
    description: item.description,
    conditions: item.conditions,
    storeId: item.storeId,
    storeName: item.storeName,
    grantId: item.grantId,
    unit: item.unit,
    costUnits: item.costUnits.toString(),
    status: item.status,
    reservedAt: item.reservedAt.toISOString(),
    expiresAt: item.expiresAt.toISOString(),
    cancelledAt: item.cancelledAt?.toISOString() ?? null,
    expiredAt: item.expiredAt?.toISOString() ?? null,
    revision: item.revision.toString(),
  };
}

function uuid(value: string, field: string, id: string) {
  if (!isUuid(value))
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      `${field} must be a UUID.`,
      id,
    );
  return value;
}
function key(value: string | undefined, id: string) {
  if (!value || value.length > 200 || value.trim() !== value || /\p{Cc}/u.test(value)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Idempotency-Key is required and invalid.',
      id,
    );
  }
  return value;
}

@Controller('me/memberships/:membershipId/redemptions')
@RequireSessionAudience('customer')
export class CustomerRedemptionsController {
  constructor(
    @Inject(RedemptionDependencies) private readonly redemptions: RedemptionOperations,
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}

  private map(error: unknown, currentRequestId: string): never {
    if (error instanceof AuthenticationError || error instanceof CustomerError)
      return mapAccessError(error, currentRequestId);
    if (error instanceof AsyncReliabilityError) {
      if (error.code === 'IDEMPOTENCY_KEY_REUSED' || error.code === 'IDEMPOTENCY_NOT_REPLAYABLE') {
        throw problem(409, error.code, 'Idempotency conflict', error.message, currentRequestId);
      }
      throw error;
    }
    if (error instanceof RedemptionError) {
      const status =
        error.code === 'REDEMPTION_NOT_FOUND'
          ? 404
          : error.code === 'REDEMPTION_INVALID'
            ? 422
            : 409;
      throw problem(status, error.code, 'Redemption rejected', error.message, currentRequestId);
    }
    throw error;
  }

  @Post()
  async create(
    @Param('membershipId') membershipValue: string,
    @Body() body: unknown,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<CustomerRedemptionResponse> {
    const currentRequestId = requestId(requestHeader);
    const membershipId = uuid(membershipValue, 'membershipId', currentRequestId);
    const idempotencyKey = key(keyHeader, currentRequestId);
    let payload;
    try {
      payload = parseCreateRedemptionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Redemption payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      return response(
        (
          await this.redemptions.reserve({
            customerId: customer.id,
            membershipId,
            rewardVersionId: payload.rewardVersionId,
            storeId: payload.storeId,
            grantId: payload.grantId ?? null,
            intentKey: payload.intentKey,
            idempotencyKey,
            actorRef: `customer:${customer.id}`,
            requestId: currentRequestId,
          })
        ).result,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get()
  async list(
    @Param('membershipId') membershipValue: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<CustomerRedemptionListResponse> {
    const currentRequestId = requestId(requestHeader);
    const membershipId = uuid(membershipValue, 'membershipId', currentRequestId);
    let page;
    try {
      page = parseRedemptionListQuery(query);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Pagination is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      const result = await this.redemptions.list(customer.id, membershipId, {
        limit: page.limit,
        cursor: decodeRedemptionCursor(page.cursor),
      });
      return { items: result.items.map(response), nextCursor: result.nextCursor };
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get(':redemptionId')
  async detail(
    @Param('membershipId') membershipValue: string,
    @Param('redemptionId') redemptionValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<CustomerRedemptionResponse> {
    const currentRequestId = requestId(requestHeader);
    const membershipId = uuid(membershipValue, 'membershipId', currentRequestId);
    const redemptionId = uuid(redemptionValue, 'redemptionId', currentRequestId);
    try {
      const customer = await this.customers.current(identity);
      return response(await this.redemptions.get(customer.id, membershipId, redemptionId));
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':redemptionId/cancellation')
  @HttpCode(200)
  async cancel(
    @Param('membershipId') membershipValue: string,
    @Param('redemptionId') redemptionValue: string,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<CustomerRedemptionResponse> {
    const currentRequestId = requestId(requestHeader);
    const membershipId = uuid(membershipValue, 'membershipId', currentRequestId);
    const redemptionId = uuid(redemptionValue, 'redemptionId', currentRequestId);
    const idempotencyKey = key(keyHeader, currentRequestId);
    try {
      const customer = await this.customers.current(identity);
      return response(
        (
          await this.redemptions.cancel({
            customerId: customer.id,
            membershipId,
            redemptionId,
            idempotencyKey,
            actorRef: `customer:${customer.id}`,
            requestId: currentRequestId,
          })
        ).result,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }
}
