import { randomUUID } from 'node:crypto';
import {
  GetBusinessMembershipChallenges,
  GetCustomerMembershipChallenges,
  ListChallengeDefinitions,
  ReplaceChallengeDefinitions,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseReplaceChallengeDefinitionsRequest,
  type ChallengeDefinitionListResponse,
  type MembershipChallengeListResponse,
} from '@fideleo/contracts';
import { PostgresChallengeGateway } from '@fideleo/database';
import {
  ChallengeError,
  StaffAccessError,
  type ChallengeDefinition,
  type MembershipChallengeView,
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

export interface ChallengeOperations {
  list: ListChallengeDefinitions['execute'];
  replace: ReplaceChallengeDefinitions['execute'];
  getBusiness: GetBusinessMembershipChallenges['execute'];
  getCustomer: GetCustomerMembershipChallenges['execute'];
}

@Injectable()
export class ChallengeDependencies implements ChallengeOperations, OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly gateway = new PostgresChallengeGateway(this.pool);
  private readonly listOperation = new ListChallengeDefinitions(this.gateway);
  private readonly replaceOperation = new ReplaceChallengeDefinitions(this.gateway);
  private readonly getBusinessOperation = new GetBusinessMembershipChallenges(this.gateway);
  private readonly getCustomerOperation = new GetCustomerMembershipChallenges(this.gateway);
  list: ChallengeOperations['list'] = (tenantId, programId, versionId) =>
    this.listOperation.execute(tenantId, programId, versionId);
  replace: ChallengeOperations['replace'] = (input) => this.replaceOperation.execute(input);
  getBusiness: ChallengeOperations['getBusiness'] = (tenantId, membershipId, asOf) =>
    this.getBusinessOperation.execute(tenantId, membershipId, asOf);
  getCustomer: ChallengeOperations['getCustomer'] = (customerId, membershipId, asOf) =>
    this.getCustomerOperation.execute(customerId, membershipId, asOf);
  async onModuleDestroy() {
    await this.pool.end();
  }
}

function definitionResponse(item: ChallengeDefinition) {
  return {
    id: item.id,
    programVersionId: item.programVersionId,
    name: item.name,
    metric: item.metric,
    target: item.target.toString(),
    startsAt: item.startsAt.toISOString(),
    endsAt: item.endsAt.toISOString(),
    bonusUnits: item.bonusUnits.toString(),
    rewardVersionId: item.rewardVersionId,
    rewardExpiresAfterDays: item.rewardExpiresAfterDays,
  };
}

function membershipResponse(view: MembershipChallengeView): MembershipChallengeListResponse {
  return {
    membershipId: view.membershipId,
    programVersionId: view.programVersionId,
    items: view.items.map((item) => ({
      ...definitionResponse(item),
      state: item.state,
      progress: item.progress.toString(),
      completedAt: item.completedAt?.toISOString() ?? null,
      disqualifiedAt: item.disqualifiedAt?.toISOString() ?? null,
      rewardRevoked: item.rewardRevoked,
    })),
  };
}

function validateScope(tenantId: string | undefined, ids: string[], currentRequestId: string) {
  if (!tenantId || !isUuid(tenantId) || ids.some((id) => !isUuid(id))) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Challenge scope is invalid.',
      currentRequestId,
    );
  }
  return tenantId;
}

function mapChallengeError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof ChallengeError)) throw error;
  const status =
    error.code === 'CHALLENGE_MEMBERSHIP_NOT_FOUND' ||
    error.code === 'CHALLENGE_PROGRAM_UNAVAILABLE'
      ? 404
      : error.code === 'CHALLENGE_VERSION_IMMUTABLE'
        ? 409
        : 422;
  throw problem(
    status,
    error.code,
    'Challenge operation rejected',
    error.message,
    currentRequestId,
  );
}

@Controller('business/programs/:programId/versions/:versionId/challenges')
export class BusinessChallengeDefinitionsController {
  constructor(
    @Inject(ChallengeDependencies) private readonly challenges: ChallengeOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Get()
  async list(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ChallengeDefinitionListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantHeader, [programId, versionId], currentRequestId);
    try {
      await this.authorization.authorize(identity, tenantId, 'programs.publish', {
        sensitive: false,
      });
      return {
        items: (await this.challenges.list(tenantId, programId, versionId)).map(definitionResponse),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapChallengeError(error, currentRequestId);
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
  ): Promise<ChallengeDefinitionListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantHeader, [programId, versionId], currentRequestId);
    let payload;
    try {
      payload = parseReplaceChallengeDefinitionsRequest(body);
    } catch (error) {
      throw problem(
        422,
        'CHALLENGE_INVALID',
        'Challenges are invalid',
        'Challenge definitions are invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorization.authorize(identity, tenantId, 'programs.publish', {
        sensitive: true,
      });
      const definitions = payload.challenges.map((item) => ({
        ...item,
        id: randomUUID(),
        tenantId,
        programVersionId: versionId,
        target: BigInt(item.target),
        startsAt: new Date(item.startsAt),
        endsAt: new Date(item.endsAt),
        bonusUnits: BigInt(item.bonusUnits),
      }));
      return {
        items: (
          await this.challenges.replace({ tenantId, programId, versionId, challenges: definitions })
        ).map(definitionResponse),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapChallengeError(error, currentRequestId);
    }
  }
}

@Controller('business/memberships/:membershipId/challenges')
export class BusinessMembershipChallengesController {
  constructor(
    @Inject(ChallengeDependencies) private readonly challenges: ChallengeOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  @Get()
  async get(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipChallengeListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validateScope(tenantHeader, [membershipId], currentRequestId);
    try {
      await this.authorization.authorizeTenantPermission(identity, tenantId, 'memberships.read');
      return membershipResponse(
        await this.challenges.getBusiness(tenantId, membershipId, new Date()),
      );
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapChallengeError(error, currentRequestId);
    }
  }
}

@Controller('me/memberships/:membershipId/challenges')
@RequireSessionAudience('customer')
export class CustomerMembershipChallengesController {
  constructor(
    @Inject(ChallengeDependencies) private readonly challenges: ChallengeOperations,
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}
  @Get()
  async get(
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipChallengeListResponse> {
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
        await this.challenges.getCustomer(customer.id, membershipId, new Date()),
      );
    } catch (error) {
      if (error instanceof AuthenticationError) return mapAccessError(error, currentRequestId);
      return mapChallengeError(error, currentRequestId);
    }
  }
}
