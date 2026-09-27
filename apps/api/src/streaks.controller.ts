import { randomUUID } from 'node:crypto';
import {
  GetBusinessMembershipStreaks,
  GetCustomerMembershipStreaks,
  ListStreakRuleDefinitions,
  ReplaceStreakRuleDefinitions,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseReplaceStreakRulesRequest,
  type MembershipStreakListResponse,
  type StreakRuleListResponse,
} from '@fideleo/contracts';
import { PostgresStreakGateway } from '@fideleo/database';
import {
  StaffAccessError,
  StreakError,
  type MembershipStreakView,
  type StreakRuleDefinition,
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
  Put,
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

export interface StreakOperations {
  list: ListStreakRuleDefinitions['execute'];
  replace: ReplaceStreakRuleDefinitions['execute'];
  getBusiness: GetBusinessMembershipStreaks['execute'];
  getCustomer: GetCustomerMembershipStreaks['execute'];
}

@Injectable()
export class StreakDependencies implements StreakOperations, OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly gateway = new PostgresStreakGateway(this.pool);
  private readonly listOperation = new ListStreakRuleDefinitions(this.gateway);
  private readonly replaceOperation = new ReplaceStreakRuleDefinitions(this.gateway);
  private readonly getBusinessOperation = new GetBusinessMembershipStreaks(this.gateway);
  private readonly getCustomerOperation = new GetCustomerMembershipStreaks(this.gateway);
  list: StreakOperations['list'] = (tenantId, programId, versionId) =>
    this.listOperation.execute(tenantId, programId, versionId);
  replace: StreakOperations['replace'] = (input) => this.replaceOperation.execute(input);
  getBusiness: StreakOperations['getBusiness'] = (tenantId, membershipId, asOf) =>
    this.getBusinessOperation.execute(tenantId, membershipId, asOf);
  getCustomer: StreakOperations['getCustomer'] = (customerId, membershipId, asOf) =>
    this.getCustomerOperation.execute(customerId, membershipId, asOf);
  async onModuleDestroy() {
    await this.pool.end();
  }
}

function ruleResponse(item: StreakRuleDefinition) {
  return {
    id: item.id,
    programVersionId: item.programVersionId,
    name: item.name,
    period: item.period,
    timezone: item.timezone,
    targetPeriods: item.targetPeriods,
    bonusUnits: item.bonusUnits.toString(),
  };
}

function membershipResponse(view: MembershipStreakView): MembershipStreakListResponse {
  return {
    membershipId: view.membershipId,
    programVersionId: view.programVersionId,
    historicalPendingReviewCount: view.historicalPendingReviewCount,
    historicalLateReviews: view.historicalLateReviews.map((review) => ({
      ...review,
      periodEndsAt: review.periodEndsAt.toISOString(),
      receivedAt: review.receivedAt.toISOString(),
    })),
    items: view.items.map((item) => ({
      ...ruleResponse(item),
      currentPeriodStartLocal: item.currentPeriodStartLocal,
      currentPeriodStartsAt: item.currentPeriodStartsAt.toISOString(),
      currentPeriodEndsAt: item.currentPeriodEndsAt.toISOString(),
      currentPeriodSuccess: item.currentPeriodSuccess,
      consecutiveSuccesses: item.consecutiveSuccesses,
      longestStreak: item.longestStreak,
      seriesStartedOn: item.seriesStartedOn,
      lastBreakPeriodStartLocal: item.lastBreakPeriodStartLocal,
      pendingReviewCount: item.pendingReviewCount,
      history: item.history.map((period) => ({
        ...period,
        startsAt: period.startsAt.toISOString(),
        endsAt: period.endsAt.toISOString(),
        firstSucceededAt: period.firstSucceededAt?.toISOString() ?? null,
        invalidatedAt: period.invalidatedAt?.toISOString() ?? null,
      })),
      lateReviews: item.lateReviews.map((review) => ({
        ...review,
        periodEndsAt: review.periodEndsAt.toISOString(),
        receivedAt: review.receivedAt.toISOString(),
      })),
    })),
  };
}

function validateScope(tenantId: string | undefined, ids: string[], currentRequestId: string) {
  if (!tenantId || !isUuid(tenantId) || ids.some((id) => !isUuid(id))) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Streak scope is invalid.',
      currentRequestId,
    );
  }
  return tenantId;
}

function mapStreakError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof StreakError)) throw error;
  const status =
    error.code === 'STREAK_MEMBERSHIP_NOT_FOUND' || error.code === 'STREAK_PROGRAM_UNAVAILABLE'
      ? 404
      : error.code === 'STREAK_VERSION_IMMUTABLE'
        ? 409
        : 422;
  throw problem(status, error.code, 'Streak operation rejected', error.message, currentRequestId);
}

@Controller('business/programs/:programId/versions/:versionId/streaks')
export class BusinessStreakRuleDefinitionsController {
  constructor(
    @Inject(StreakDependencies) private readonly streaks: StreakOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Get()
  async list(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StreakRuleListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantHeader, [programId, versionId], currentRequestId);
    try {
      await this.authorization.authorize(identity, tenantId, 'programs.publish', {
        sensitive: false,
      });
      return { items: (await this.streaks.list(tenantId, programId, versionId)).map(ruleResponse) };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapStreakError(error, currentRequestId);
    }
  }

  @Put()
  async replace(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StreakRuleListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantHeader, [programId, versionId], currentRequestId);
    let payload;
    try {
      payload = parseReplaceStreakRulesRequest(body);
    } catch (error) {
      throw problem(
        422,
        'STREAK_INVALID',
        'Streak rules are invalid',
        'Streak rule definitions are invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorization.authorize(identity, tenantId, 'programs.publish', {
        sensitive: true,
      });
      const rules = payload.rules.map((item) => ({
        ...item,
        id: randomUUID(),
        tenantId,
        programVersionId: versionId,
        bonusUnits: BigInt(item.bonusUnits),
      }));
      return {
        items: (await this.streaks.replace({ tenantId, programId, versionId, rules })).map(
          ruleResponse,
        ),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapStreakError(error, currentRequestId);
    }
  }
}

@Controller('business/memberships/:membershipId/streaks')
export class BusinessMembershipStreaksController {
  constructor(
    @Inject(StreakDependencies) private readonly streaks: StreakOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  @Get()
  async get(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipStreakListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantHeader, [membershipId], currentRequestId);
    try {
      await this.authorization.authorizeTenantPermission(identity, tenantId, 'memberships.read');
      return membershipResponse(await this.streaks.getBusiness(tenantId, membershipId, new Date()));
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapStreakError(error, currentRequestId);
    }
  }
}

@Controller('me/memberships/:membershipId/streaks')
@RequireSessionAudience('customer')
export class CustomerMembershipStreaksController {
  constructor(
    @Inject(StreakDependencies) private readonly streaks: StreakOperations,
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}
  @Get()
  async get(
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipStreakListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(membershipId)) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'membershipId must be a UUID.',
        currentRequestId,
      );
    }
    try {
      const customer = await this.customers.current(identity);
      return membershipResponse(
        await this.streaks.getCustomer(customer.id, membershipId, new Date()),
      );
    } catch (error) {
      if (error instanceof AuthenticationError) return mapAccessError(error, currentRequestId);
      return mapStreakError(error, currentRequestId);
    }
  }
}
