import {
  ArchiveRewardCatalogItem,
  CreateOnboardingRewardCatalogItem,
  CreateRewardCatalogItem,
  CreateRewardVersionDraft,
  decodeRewardCursor,
  GetBusinessReward,
  ListBusinessRewards,
  ListCustomerRewards,
  ListRewardCatalogOptions,
  PublishRewardVersionDraft,
  UpdateRewardStoreStock,
  UpdateRewardVersionDraft,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCreateRewardRequest,
  parseCreateRewardVersionRequest,
  parseRewardListQuery,
  parseUpdateRewardStockRequest,
  parseUpdateRewardVersionRequest,
  type BusinessRewardListResponse,
  type BusinessRewardOptionsResponse,
  type BusinessRewardResponse,
  type CustomerRewardListResponse,
} from '@fideleo/contracts';
import { AsyncReliabilityError, PostgresRewardCatalogGateway } from '@fideleo/database';
import {
  CustomerError,
  RewardError,
  StaffAccessError,
  rewardStockAvailable,
  type CustomerRewardCatalogItem,
  type RewardSnapshot,
  type StaffAccess,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface RewardOperations {
  create: CreateRewardCatalogItem['execute'];
  createOnboarding: CreateOnboardingRewardCatalogItem['execute'];
  createDraft: CreateRewardVersionDraft['execute'];
  updateDraft: UpdateRewardVersionDraft['execute'];
  publish: PublishRewardVersionDraft['execute'];
  updateStock: UpdateRewardStoreStock['execute'];
  archive: ArchiveRewardCatalogItem['execute'];
  getBusiness: GetBusinessReward['execute'];
  listBusiness: ListBusinessRewards['execute'];
  listCustomer: ListCustomerRewards['execute'];
  listOptions: ListRewardCatalogOptions['execute'];
}

@Injectable()
export class RewardDependencies implements RewardOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly gateway: PostgresRewardCatalogGateway;
  private readonly operations: {
    create: CreateRewardCatalogItem;
    createOnboarding: CreateOnboardingRewardCatalogItem;
    createDraft: CreateRewardVersionDraft;
    updateDraft: UpdateRewardVersionDraft;
    publish: PublishRewardVersionDraft;
    updateStock: UpdateRewardStoreStock;
    archive: ArchiveRewardCatalogItem;
    getBusiness: GetBusinessReward;
    listBusiness: ListBusinessRewards;
    listCustomer: ListCustomerRewards;
    listOptions: ListRewardCatalogOptions;
  };

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    this.gateway = new PostgresRewardCatalogGateway(this.pool);
    this.operations = {
      create: new CreateRewardCatalogItem(this.gateway),
      createOnboarding: new CreateOnboardingRewardCatalogItem(this.gateway),
      createDraft: new CreateRewardVersionDraft(this.gateway),
      updateDraft: new UpdateRewardVersionDraft(this.gateway),
      publish: new PublishRewardVersionDraft(this.gateway),
      updateStock: new UpdateRewardStoreStock(this.gateway),
      archive: new ArchiveRewardCatalogItem(this.gateway),
      getBusiness: new GetBusinessReward(this.gateway),
      listBusiness: new ListBusinessRewards(this.gateway),
      listCustomer: new ListCustomerRewards(this.gateway, () => new Date()),
      listOptions: new ListRewardCatalogOptions(this.gateway),
    };
  }

  create: RewardOperations['create'] = (command) => this.operations.create.execute(command);
  createOnboarding: RewardOperations['createOnboarding'] = (command) =>
    this.operations.createOnboarding.execute(command);
  createDraft: RewardOperations['createDraft'] = (command) =>
    this.operations.createDraft.execute(command);
  updateDraft: RewardOperations['updateDraft'] = (command) =>
    this.operations.updateDraft.execute(command);
  publish: RewardOperations['publish'] = (command) => this.operations.publish.execute(command);
  updateStock: RewardOperations['updateStock'] = (command) =>
    this.operations.updateStock.execute(command);
  archive: RewardOperations['archive'] = (command) => this.operations.archive.execute(command);
  getBusiness: RewardOperations['getBusiness'] = (tenantId, rewardId) =>
    this.operations.getBusiness.execute(tenantId, rewardId);
  listBusiness: RewardOperations['listBusiness'] = (tenantId, page) =>
    this.operations.listBusiness.execute(tenantId, page);
  listCustomer: RewardOperations['listCustomer'] = (customerId, membershipId, page) =>
    this.operations.listCustomer.execute(customerId, membershipId, page);
  listOptions: RewardOperations['listOptions'] = (tenantId) =>
    this.operations.listOptions.execute(tenantId);

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function businessResponse(snapshot: RewardSnapshot, access: StaffAccess): BusinessRewardResponse {
  const visibleStocks = access.membership.allStores
    ? snapshot.stocks
    : snapshot.stocks.filter((stock) => access.storeIds.includes(stock.storeId));
  return {
    id: snapshot.reward.id,
    programId: snapshot.reward.programId,
    name: snapshot.reward.name,
    status: snapshot.reward.status,
    revision: snapshot.reward.revision.toString(),
    createdAt: snapshot.reward.createdAt.toISOString(),
    updatedAt: snapshot.reward.updatedAt.toISOString(),
    archivedAt: snapshot.reward.archivedAt?.toISOString() ?? null,
    versions: snapshot.versions.map((version) => ({
      id: version.id,
      version: version.version,
      unit: version.unit,
      status: version.status,
      description: version.description,
      costUnits: version.costUnits.toString(),
      conditions: version.conditions,
      revision: version.revision.toString(),
      validFrom: version.validFrom.toISOString(),
      validTo: version.validTo?.toISOString() ?? null,
      createdAt: version.createdAt.toISOString(),
      updatedAt: version.updatedAt.toISOString(),
      publishedAt: version.publishedAt?.toISOString() ?? null,
      retiredAt: version.retiredAt?.toISOString() ?? null,
    })),
    stocks: visibleStocks.map((stock) => ({
      id: stock.id,
      storeId: stock.storeId,
      mode: stock.mode,
      remainingQuantity: stock.remainingQuantity?.toString() ?? null,
      reservedQuantity: stock.reservedQuantity.toString(),
      availableQuantity: rewardStockAvailable(stock)?.toString() ?? null,
      revision: stock.revision.toString(),
      createdAt: stock.createdAt.toISOString(),
      updatedAt: stock.updatedAt.toISOString(),
    })),
  };
}

function customerResponse(item: CustomerRewardCatalogItem) {
  return {
    ...item,
    costUnits: item.costUnits.toString(),
    stores: item.stores.map((stock) => ({
      ...stock,
      remainingQuantity: stock.remainingQuantity?.toString() ?? null,
      reservedQuantity: stock.reservedQuantity.toString(),
      availableQuantity: stock.availableQuantity?.toString() ?? null,
    })),
  };
}

function validateUuid(value: string | undefined, path: string, currentRequestId: string): string {
  if (!value || !isUuid(value)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      `${path} must be a UUID.`,
      currentRequestId,
      [{ path, code: 'INVALID_UUID' }],
    );
  }
  return value;
}

function idempotencyKey(value: string | undefined, currentRequestId: string): string {
  if (!value || value.length > 120 || value.trim() !== value || /\p{Cc}/u.test(value)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Idempotency-Key is required and invalid.',
      currentRequestId,
      [{ path: 'Idempotency-Key', code: 'INVALID_IDEMPOTENCY_KEY' }],
    );
  }
  return value;
}

function rewardPage(value: unknown, currentRequestId: string) {
  try {
    return parseRewardListQuery(value);
  } catch (error) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Reward pagination is invalid.',
      currentRequestId,
      asValidationErrors(error),
    );
  }
}

function precondition(
  value: string | undefined,
  kind: 'version' | 'published' | 'stock' | 'reward',
  currentRequestId: string,
): bigint {
  if (!value) {
    throw problem(
      428,
      kind === 'stock' ? 'REWARD_STOCK_VERSION_REQUIRED' : 'REWARD_VERSION_REQUIRED',
      'Reward version required',
      'If-Match is required for this mutation.',
      currentRequestId,
    );
  }
  const match = new RegExp(`^"${kind}-(0|[1-9]\\d*)"$`, 'u').exec(value);
  if (!match?.[1]) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      `If-Match must use "${kind}-N".`,
      currentRequestId,
      [{ path: 'If-Match', code: 'INVALID_VERSION' }],
    );
  }
  return BigInt(match[1]);
}

function mapRewardError(error: unknown, currentRequestId: string): never {
  if (error instanceof AsyncReliabilityError) {
    const code =
      error.code === 'IDEMPOTENCY_KEY_REUSED'
        ? 'IDEMPOTENCY_KEY_REUSED'
        : 'IDEMPOTENCY_NOT_REPLAYABLE';
    throw problem(409, code, 'Idempotency conflict', error.message, currentRequestId);
  }
  if (!(error instanceof RewardError)) throw error;
  const status = error.code.includes('NOT_FOUND')
    ? 404
    : error.code.includes('PRECONDITION') || error.code === 'REWARD_STOCK_VERSION_CONFLICT'
      ? 412
      : error.code.includes('INVALID') ||
          error.code === 'REWARD_COST_INVALID' ||
          error.code === 'REWARD_CONDITIONS_INVALID'
        ? 422
        : 409;
  throw problem(
    status,
    error.code,
    status === 404 ? 'Reward not found' : 'Reward operation rejected',
    error.message,
    currentRequestId,
  );
}

@Controller('business/rewards')
@RequireSessionAudience('staff')
export class BusinessRewardsController {
  constructor(
    @Inject(RewardDependencies) private readonly rewards: RewardOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  private async authorize(identity: AuthenticatedIdentity, tenantId: string, storeId?: string) {
    return storeId
      ? this.authorization.authorize(identity, tenantId, 'rewards.manage', {
          storeId,
          sensitive: true,
        })
      : this.authorization.authorizeTenantPermission(identity, tenantId, 'rewards.manage', {
          sensitive: true,
        });
  }

  private map(error: unknown, currentRequestId: string): never {
    if (error instanceof StaffAccessError || error instanceof AuthenticationError)
      return mapAccessError(error, currentRequestId);
    return mapRewardError(error, currentRequestId);
  }

  @Get()
  async list(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    try {
      const page = rewardPage(query, currentRequestId);
      const staff = await this.authorize(identity, tenantId);
      const result = await this.rewards.listBusiness(tenantId, {
        limit: page.limit,
        cursor: decodeRewardCursor(page.cursor),
      });
      return {
        items: result.items.map((item) => businessResponse(item, staff.access)),
        nextCursor: result.nextCursor,
      };
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get('options')
  async options(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardOptionsResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    try {
      const staff = await this.authorize(identity, tenantId);
      const options = await this.rewards.listOptions(tenantId);
      return {
        programs: options.programs,
        stores: staff.access.membership.allStores
          ? options.stores
          : options.stores.filter((store) => staff.access.storeIds.includes(store.id)),
      };
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Get(':rewardId')
  async get(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('rewardId') rewardIdValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const rewardId = validateUuid(rewardIdValue, 'rewardId', currentRequestId);
    try {
      const staff = await this.authorize(identity, tenantId);
      return businessResponse(await this.rewards.getBusiness(tenantId, rewardId), staff.access);
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post()
  async create(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const key = idempotencyKey(keyHeader, currentRequestId);
    let payload;
    try {
      payload = parseCreateRewardRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Reward payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorize(identity, tenantId);
      return businessResponse(
        (
          await this.rewards.create({
            tenantId,
            idempotencyKey: key,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
            ...payload,
            costUnits: BigInt(payload.costUnits),
          })
        ).result,
        staff.access,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':rewardId/versions')
  async createDraft(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Param('rewardId') rewardIdValue: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const rewardId = validateUuid(rewardIdValue, 'rewardId', currentRequestId);
    const key = idempotencyKey(keyHeader, currentRequestId);
    let payload;
    try {
      payload = parseCreateRewardVersionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Reward version payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorize(identity, tenantId);
      return businessResponse(
        (
          await this.rewards.createDraft({
            tenantId,
            rewardId,
            idempotencyKey: key,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
            ...payload,
            costUnits: BigInt(payload.costUnits),
          })
        ).result,
        staff.access,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Patch(':rewardId/versions/:versionId')
  async updateDraft(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('rewardId') rewardIdValue: string,
    @Param('versionId') versionIdValue: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const rewardId = validateUuid(rewardIdValue, 'rewardId', currentRequestId);
    const versionId = validateUuid(versionIdValue, 'versionId', currentRequestId);
    const key = idempotencyKey(keyHeader, currentRequestId);
    const expectedRevision = precondition(ifMatch, 'version', currentRequestId);
    let payload;
    try {
      payload = parseUpdateRewardVersionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Reward version payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorize(identity, tenantId);
      return businessResponse(
        (
          await this.rewards.updateDraft({
            tenantId,
            rewardId,
            versionId,
            expectedRevision,
            idempotencyKey: key,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
            ...payload,
            costUnits: payload.costUnits === undefined ? undefined : BigInt(payload.costUnits),
          })
        ).result,
        staff.access,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':rewardId/versions/:versionId/publication')
  async publish(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('rewardId') rewardIdValue: string,
    @Param('versionId') versionIdValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const rewardId = validateUuid(rewardIdValue, 'rewardId', currentRequestId);
    const versionId = validateUuid(versionIdValue, 'versionId', currentRequestId);
    const key = idempotencyKey(keyHeader, currentRequestId);
    const expected = precondition(ifMatch, 'published', currentRequestId);
    if (expected > BigInt(Number.MAX_SAFE_INTEGER))
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Published version is out of range.',
        currentRequestId,
      );
    try {
      const staff = await this.authorize(identity, tenantId);
      return businessResponse(
        (
          await this.rewards.publish({
            tenantId,
            rewardId,
            versionId,
            expectedPublishedVersion: Number(expected),
            idempotencyKey: key,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
          })
        ).result,
        staff.access,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Put(':rewardId/stores/:storeId/stock')
  async stock(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('rewardId') rewardIdValue: string,
    @Param('storeId') storeIdValue: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const rewardId = validateUuid(rewardIdValue, 'rewardId', currentRequestId);
    const storeId = validateUuid(storeIdValue, 'storeId', currentRequestId);
    const key = idempotencyKey(keyHeader, currentRequestId);
    const expectedRevision = precondition(ifMatch, 'stock', currentRequestId);
    let payload;
    try {
      payload = parseUpdateRewardStockRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Reward stock payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorize(identity, tenantId, storeId);
      return businessResponse(
        (
          await this.rewards.updateStock({
            tenantId,
            rewardId,
            storeId,
            expectedRevision,
            idempotencyKey: key,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
            mode: payload.mode,
            remainingQuantity:
              payload.mode === 'BOUNDED' ? BigInt(payload.remainingQuantity) : null,
            reason: payload.reason ?? null,
          })
        ).result,
        staff.access,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Post(':rewardId/archive')
  async archive(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') keyHeader: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Param('rewardId') rewardIdValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessRewardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateUuid(tenantHeader, 'X-Tenant-Id', currentRequestId);
    const rewardId = validateUuid(rewardIdValue, 'rewardId', currentRequestId);
    const key = idempotencyKey(keyHeader, currentRequestId);
    const expectedRevision = precondition(ifMatch, 'reward', currentRequestId);
    try {
      const staff = await this.authorize(identity, tenantId);
      return businessResponse(
        (
          await this.rewards.archive({
            tenantId,
            rewardId,
            expectedRevision,
            idempotencyKey: key,
            actorRef: staff.actorRef,
            requestId: currentRequestId,
          })
        ).result,
        staff.access,
      );
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }
}

@Controller('me/memberships/:membershipId/rewards')
@RequireSessionAudience('customer')
export class CustomerRewardsController {
  constructor(
    @Inject(RewardDependencies) private readonly rewards: RewardOperations,
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}

  @Get()
  async list(
    @Param('membershipId') membershipIdValue: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerRewardListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const membershipId = validateUuid(membershipIdValue, 'membershipId', currentRequestId);
    try {
      const page = rewardPage(query, currentRequestId);
      const customer = await this.customers.current(identity);
      const result = await this.rewards.listCustomer(customer.id, membershipId, {
        limit: page.limit,
        cursor: decodeRewardCursor(page.cursor),
      });
      return { items: result.items.map(customerResponse), nextCursor: result.nextCursor };
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof CustomerError)
        return mapAccessError(error, currentRequestId);
      return mapRewardError(error, currentRequestId);
    }
  }
}
