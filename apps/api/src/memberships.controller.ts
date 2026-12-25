import {
  ActivateBusinessMembership,
  CloseMyMembership,
  decodeMembershipCursor,
  GetBusinessMembership,
  JoinMembership,
  ListMyMemberships,
  SuspendBusinessMembership,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseJoinMembershipRequest,
  parseMembershipListQuery,
  type BusinessMembershipProfileResponse,
  type MembershipListResponse,
  type MembershipResponse,
} from '@fideleo/contracts';
import { PostgresMembershipRepository } from '@fideleo/database';
import {
  MembershipError,
  StaffAccessError,
  type BusinessMembershipProfile,
  type Customer,
  type Membership,
  type MembershipPage,
} from '@fideleo/domain';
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
import { randomUUID } from 'node:crypto';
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

export interface MembershipOperations {
  join(tenantId: string, customer: Customer): Promise<Membership>;
  list(customer: Customer, limit: number, cursor?: string): Promise<MembershipPage>;
  close(customer: Customer, membershipId: string): Promise<Membership>;
  getBusiness(tenantId: string, membershipId: string): Promise<BusinessMembershipProfile>;
  suspendBusiness(tenantId: string, membershipId: string): Promise<Membership>;
  activateBusiness(tenantId: string, membershipId: string): Promise<Membership>;
}

@Injectable()
export class MembershipDependencies implements MembershipOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly joinMembership: JoinMembership;
  private readonly listMyMemberships: ListMyMemberships;
  private readonly closeMyMembership: CloseMyMembership;
  private readonly getBusinessMembership: GetBusinessMembership;
  private readonly suspendBusinessMembership: SuspendBusinessMembership;
  private readonly activateBusinessMembership: ActivateBusinessMembership;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    const repository = new PostgresMembershipRepository(this.pool);
    const dependencies = { repository, newId: randomUUID, now: () => new Date() };
    this.joinMembership = new JoinMembership(dependencies);
    this.listMyMemberships = new ListMyMemberships(repository);
    this.closeMyMembership = new CloseMyMembership(dependencies);
    this.getBusinessMembership = new GetBusinessMembership(repository);
    this.suspendBusinessMembership = new SuspendBusinessMembership(dependencies);
    this.activateBusinessMembership = new ActivateBusinessMembership(dependencies);
  }

  join(tenantId: string, customer: Customer): Promise<Membership> {
    return this.joinMembership.execute(tenantId, customer);
  }

  list(customer: Customer, limit: number, cursor?: string): Promise<MembershipPage> {
    return this.listMyMemberships.execute(customer, {
      limit,
      cursor: decodeMembershipCursor(cursor),
    });
  }

  close(customer: Customer, membershipId: string): Promise<Membership> {
    return this.closeMyMembership.execute(customer, membershipId);
  }

  getBusiness(tenantId: string, membershipId: string): Promise<BusinessMembershipProfile> {
    return this.getBusinessMembership.execute(tenantId, membershipId);
  }

  suspendBusiness(tenantId: string, membershipId: string): Promise<Membership> {
    return this.suspendBusinessMembership.execute(tenantId, membershipId);
  }

  activateBusiness(tenantId: string, membershipId: string): Promise<Membership> {
    return this.activateBusinessMembership.execute(tenantId, membershipId);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function membershipResponse(value: Membership): MembershipResponse {
  return {
    membershipId: value.id,
    tenantId: value.tenantId,
    status: value.status,
    createdAt: value.createdAt.toISOString(),
    updatedAt: value.updatedAt.toISOString(),
    suspendedAt: value.suspendedAt?.toISOString() ?? null,
    closedAt: value.closedAt?.toISOString() ?? null,
    reactivatedAt: value.reactivatedAt?.toISOString() ?? null,
  };
}

function validateId(value: string, path: string, currentRequestId: string): void {
  if (!isUuid(value)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'A Membership scope identifier is invalid.',
      currentRequestId,
      [{ path, code: 'INVALID_UUID' }],
    );
  }
}

function mapMembershipError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof MembershipError)) throw error;
  const status =
    error.code === 'MEMBERSHIP_NOT_FOUND' ? 404 : error.code === 'MEMBERSHIP_INVALID' ? 422 : 409;
  throw problem(
    status,
    error.code,
    status === 404
      ? 'Membership not found'
      : status === 422
        ? 'Membership request invalid'
        : 'Membership operation rejected',
    error.message,
    currentRequestId,
  );
}

@Controller()
@RequireSessionAudience('customer')
export class CustomerMembershipsController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(MembershipDependencies) private readonly memberships: MembershipOperations,
  ) {}

  @Post('tenants/:tenantId/memberships')
  @HttpCode(200)
  async join(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipResponse> {
    const currentRequestId = requestId(requestIdHeader);
    validateId(tenantId, 'tenantId', currentRequestId);
    try {
      parseJoinMembershipRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Membership join accepts no caller-supplied identity.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      return membershipResponse(await this.memberships.join(tenantId, customer));
    } catch (error) {
      try {
        return mapAccessError(error, currentRequestId);
      } catch (mapped) {
        return mapMembershipError(mapped, currentRequestId);
      }
    }
  }

  @Get('me/memberships')
  async list(
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let page;
    try {
      page = parseMembershipListQuery(query);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Membership pagination is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      const result = await this.memberships.list(customer, page.limit, page.cursor);
      return { items: result.items.map(membershipResponse), nextCursor: result.nextCursor };
    } catch (error) {
      try {
        return mapAccessError(error, currentRequestId);
      } catch (mapped) {
        return mapMembershipError(mapped, currentRequestId);
      }
    }
  }

  @Post('me/memberships/:membershipId/closure')
  @HttpCode(200)
  async close(
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipResponse> {
    const currentRequestId = requestId(requestIdHeader);
    validateId(membershipId, 'membershipId', currentRequestId);
    try {
      const customer = await this.customers.current(identity);
      return membershipResponse(await this.memberships.close(customer, membershipId));
    } catch (error) {
      try {
        return mapAccessError(error, currentRequestId);
      } catch (mapped) {
        return mapMembershipError(mapped, currentRequestId);
      }
    }
  }
}

@Controller('tenants/:tenantId/memberships')
@RequireSessionAudience('staff')
export class BusinessMembershipsController {
  constructor(
    @Inject(MembershipDependencies) private readonly memberships: MembershipOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  private validate(tenantId: string, membershipId: string, currentRequestId: string): void {
    validateId(tenantId, 'tenantId', currentRequestId);
    validateId(membershipId, 'membershipId', currentRequestId);
  }

  @Get(':membershipId')
  async get(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessMembershipProfileResponse> {
    const currentRequestId = requestId(requestIdHeader);
    this.validate(tenantId, membershipId, currentRequestId);
    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'memberships.read');
      const profile = await this.memberships.getBusiness(tenantId, membershipId);
      return {
        ...membershipResponse(profile.membership),
        verifiedEmail:
          staff.access.membership.role === 'OWNER' || staff.access.membership.role === 'MANAGER'
            ? profile.verifiedEmail
            : null,
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapMembershipError(error, currentRequestId);
    }
  }

  @Post(':membershipId/suspension')
  @HttpCode(200)
  async suspend(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipResponse> {
    return this.transition('suspend', tenantId, membershipId, identity, requestIdHeader);
  }

  @Post(':membershipId/activation')
  @HttpCode(200)
  async activate(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipResponse> {
    return this.transition('activate', tenantId, membershipId, identity, requestIdHeader);
  }

  private async transition(
    action: 'suspend' | 'activate',
    tenantId: string,
    membershipId: string,
    identity: AuthenticatedIdentity,
    requestIdHeader?: string,
  ): Promise<MembershipResponse> {
    const currentRequestId = requestId(requestIdHeader);
    this.validate(tenantId, membershipId, currentRequestId);
    try {
      await this.authorization.authorize(identity, tenantId, 'memberships.manage', {
        sensitive: true,
      });
      return membershipResponse(
        action === 'suspend'
          ? await this.memberships.suspendBusiness(tenantId, membershipId)
          : await this.memberships.activateBusiness(tenantId, membershipId),
      );
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapMembershipError(error, currentRequestId);
    }
  }
}
