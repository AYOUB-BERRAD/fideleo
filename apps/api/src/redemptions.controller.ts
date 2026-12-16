import {
  CancelRedemption,
  decodeRedemptionCursor,
  FulfillRedemption,
  GetCustomerRedemption,
  ListCustomerRedemptions,
  RedeemAtCounter,
  ReserveReward,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCounterRedemptionRequest,
  parseCreateRedemptionRequest,
  parseFulfillRedemptionRequest,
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
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface RedemptionOperations {
  reserve: ReserveReward['execute'];
  cancel: CancelRedemption['execute'];
  fulfill: FulfillRedemption['execute'];
  redeemAtCounter: RedeemAtCounter['execute'];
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
  private readonly fulfillOperation = new FulfillRedemption(this.gateway);
  private readonly counterOperation = new RedeemAtCounter(this.gateway);
  private readonly getOperation = new GetCustomerRedemption(this.gateway);
  private readonly listOperation = new ListCustomerRedemptions(this.gateway);
  reserve: RedemptionOperations['reserve'] = (command) => this.reserveOperation.execute(command);
  cancel: RedemptionOperations['cancel'] = (command) => this.cancelOperation.execute(command);
  fulfill: RedemptionOperations['fulfill'] = (command) => this.fulfillOperation.execute(command);
  redeemAtCounter: RedemptionOperations['redeemAtCounter'] = (command) =>
    this.counterOperation.execute(command);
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
    // V1 compatibility: the original enum cannot be widened. `redemptionState` is canonical;
    // fulfilled rows use the safe legacy terminal placeholder until a future v2 removes `status`.
    status: item.status === 'FULFILLED' ? 'EXPIRED' : item.status,
    redemptionState: item.status,
    reservedAt: item.reservedAt.toISOString(),
    expiresAt: item.expiresAt.toISOString(),
    cancelledAt: item.cancelledAt?.toISOString() ?? null,
    expiredAt: item.expiredAt?.toISOString() ?? null,
    fulfilledAt: item.fulfilledAt?.toISOString() ?? null,
    fulfillmentNonce: item.fulfillmentNonce,
    revision: item.revision.toString(),
  };
}

function mapRedemptionError(error: unknown, currentRequestId: string): never {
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
      error.code === 'REDEMPTION_NOT_FOUND' || error.code === 'REDEMPTION_FULFILLMENT_NOT_FOUND'
        ? 404
        : error.code === 'REDEMPTION_INVALID'
          ? 422
          : error.code === 'REDEMPTION_COUNTER_CODE_LOCKED'
            ? 429
            : 409;
    throw problem(status, error.code, 'Redemption rejected', error.message, currentRequestId);
  }
  return mapAccessError(error, currentRequestId);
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
    return mapRedemptionError(error, currentRequestId);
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

@Controller('tenants/:tenantId/stores/:storeId/redemptions/fulfillment')
@RequireSessionAudience('staff')
export class StaffRedemptionsController {
  constructor(
    @Inject(RedemptionDependencies) private readonly redemptions: RedemptionOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  @HttpCode(200)
  async fulfill(
    @Param('tenantId') tenantValue: string,
    @Param('storeId') storeValue: string,
    @Body() body: unknown,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<CustomerRedemptionResponse> {
    const currentRequestId = requestId(requestHeader);
    const tenantId = uuid(tenantValue, 'tenantId', currentRequestId);
    const storeId = uuid(storeValue, 'storeId', currentRequestId);
    const idempotencyKey = key(keyHeader, currentRequestId);
    let payload;
    try {
      payload = parseFulfillRedemptionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Fulfillment payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'rewards.fulfill', {
        storeId,
        sensitive: true,
      });
      return response(
        (
          await this.redemptions.fulfill({
            tenantId,
            storeId,
            staffMembershipId: staff.access.membership.id,
            nonce: payload.nonce,
            idempotencyKey,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
          })
        ).result,
      );
    } catch (error) {
      return mapRedemptionError(error, currentRequestId);
    }
  }
}

/**
 * Retrait en caisse avec la carte Wallet (FID-85, ADR-018 proposé) : lecture de carte récente du
 * même poste + code de retrait à 4 chiffres dit par le client.
 */
@Controller('tenants/:tenantId/stores/:storeId/redemptions/counter')
@RequireSessionAudience('staff')
export class StaffCounterRedemptionsController {
  constructor(
    @Inject(RedemptionDependencies) private readonly redemptions: RedemptionOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  @HttpCode(200)
  async redeem(
    @Param('tenantId') tenantValue: string,
    @Param('storeId') storeValue: string,
    @Body() body: unknown,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<CustomerRedemptionResponse> {
    const currentRequestId = requestId(requestHeader);
    const tenantId = uuid(tenantValue, 'tenantId', currentRequestId);
    const storeId = uuid(storeValue, 'storeId', currentRequestId);
    const idempotencyKey = key(keyHeader, currentRequestId);
    let payload;
    try {
      payload = parseCounterRedemptionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Counter redemption payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'rewards.fulfill', {
        storeId,
        sensitive: true,
      });
      return response(
        (
          await this.redemptions.redeemAtCounter({
            tenantId,
            storeId,
            staffMembershipId: staff.access.membership.id,
            resolutionId: payload.resolutionId,
            withdrawalCode: payload.withdrawalCode,
            idempotencyKey,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
          })
        ).result,
      );
    } catch (error) {
      return mapRedemptionError(error, currentRequestId);
    }
  }
}
