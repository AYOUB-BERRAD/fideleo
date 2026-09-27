import { randomUUID } from 'node:crypto';
import {
  GetBusinessMembershipTier,
  ListTierDefinitions,
  ReplaceTierDefinitions,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseReplaceTierDefinitionsRequest,
  type MembershipTierResponse,
  type TierDefinitionListResponse,
} from '@fideleo/contracts';
import { PostgresTierGateway } from '@fideleo/database';
import {
  StaffAccessError,
  TierError,
  type MembershipTierView,
  type TierDefinition,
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
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface TierOperations {
  list: ListTierDefinitions['execute'];
  replace: ReplaceTierDefinitions['execute'];
  getBusiness: GetBusinessMembershipTier['execute'];
}

@Injectable()
export class TierDependencies implements TierOperations, OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly gateway = new PostgresTierGateway(this.pool);
  private readonly listOperation = new ListTierDefinitions(this.gateway);
  private readonly replaceOperation = new ReplaceTierDefinitions(this.gateway);
  private readonly getOperation = new GetBusinessMembershipTier(this.gateway);
  list: TierOperations['list'] = (tenantId, programId, versionId) =>
    this.listOperation.execute(tenantId, programId, versionId);
  replace: TierOperations['replace'] = (input) => this.replaceOperation.execute(input);
  getBusiness: TierOperations['getBusiness'] = (tenantId, membershipId, asOf) =>
    this.getOperation.execute(tenantId, membershipId, asOf);
  async onModuleDestroy() {
    await this.pool.end();
  }
}

function definitionResponse(item: TierDefinition) {
  return {
    id: item.id,
    programVersionId: item.programVersionId,
    rank: item.rank,
    name: item.name,
    threshold: item.threshold.toString(),
    windowDays: item.windowDays,
    benefits: [...item.benefits],
  };
}
function membershipResponse(view: MembershipTierView): MembershipTierResponse {
  return {
    membershipId: view.membershipId,
    programId: view.programId,
    programVersionId: view.programVersionId,
    qualifyingUnits: view.qualifyingUnits.toString(),
    windowDays: view.windowDays,
    current: view.current ? definitionResponse(view.current) : null,
    next: view.next ? definitionResponse(view.next) : null,
    unitsToNext: view.unitsToNext?.toString() ?? null,
    history: view.history.map((item) => ({
      id: item.id,
      programVersionId: item.programVersionId,
      tierDefinitionId: item.tierDefinitionId,
      tierName: item.tierName,
      startsAt: item.startsAt.toISOString(),
      endsAt: item.endsAt?.toISOString() ?? null,
      qualifyingUnits: item.qualifyingUnits.toString(),
    })),
  };
}
function scope(tenantId: string | undefined, ids: string[], currentRequestId: string): string {
  if (!tenantId || !isUuid(tenantId) || ids.some((id) => !isUuid(id))) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Tier scope is invalid.',
      currentRequestId,
    );
  }
  return tenantId;
}
function mapTierError(error: unknown, currentRequestId: string): never {
  if (error instanceof TierError) {
    const status =
      error.code === 'TIER_MEMBERSHIP_NOT_FOUND' || error.code === 'TIER_PROGRAM_UNAVAILABLE'
        ? 404
        : error.code === 'TIER_VERSION_IMMUTABLE' || error.code === 'TIER_REEVALUATION_OUT_OF_ORDER'
          ? 409
          : 422;
    throw problem(status, error.code, 'Tier operation rejected', error.message, currentRequestId);
  }
  throw error;
}

@Controller('business/programs/:programId/versions/:versionId/tiers')
export class BusinessTierDefinitionsController {
  constructor(
    @Inject(TierDependencies) private readonly tiers: TierOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  @Get()
  async list(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('programId') programId: string,
    @Param('versionId') versionId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<TierDefinitionListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = scope(tenantHeader, [programId, versionId], currentRequestId);
    try {
      await this.authorization.authorize(identity, tenantId, 'programs.publish', {
        sensitive: false,
      });
      return {
        items: (await this.tiers.list(tenantId, programId, versionId)).map(definitionResponse),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapTierError(error, currentRequestId);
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
  ): Promise<TierDefinitionListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = scope(tenantHeader, [programId, versionId], currentRequestId);
    let payload;
    try {
      payload = parseReplaceTierDefinitionsRequest(body);
    } catch (error) {
      throw problem(
        422,
        'TIER_INVALID',
        'Tier definitions are invalid',
        'Ranks must be unique and thresholds strictly increasing.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      await this.authorization.authorize(identity, tenantId, 'programs.publish', {
        sensitive: true,
      });
      const definitions = payload.tiers.map((item) => ({
        id: randomUUID(),
        tenantId,
        programVersionId: versionId,
        rank: item.rank,
        name: item.name,
        threshold: BigInt(item.threshold),
        windowDays: 365 as const,
        benefits: item.benefits,
      }));
      return {
        items: (await this.tiers.replace({ tenantId, programId, versionId, definitions })).map(
          definitionResponse,
        ),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapTierError(error, currentRequestId);
    }
  }
}

@Controller('business/memberships/:membershipId/tier')
export class BusinessMembershipTierController {
  constructor(
    @Inject(TierDependencies) private readonly tiers: TierOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  @Get()
  async get(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipTierResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = scope(tenantHeader, [membershipId], currentRequestId);
    try {
      await this.authorization.authorizeTenantPermission(identity, tenantId, 'memberships.read');
      return membershipResponse(await this.tiers.getBusiness(tenantId, membershipId, new Date()));
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      return mapTierError(error, currentRequestId);
    }
  }
}
