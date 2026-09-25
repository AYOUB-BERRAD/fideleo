import { parseApiEnvironment } from '@fideleo/config';
import {
  parseUpsertPosMemberMappingRequest,
  parseUpsertPosStoreMappingRequest,
  type BusinessPosConnectionDetailResponse,
  type BusinessPosConnectionListResponse,
  type PosMappingResponse,
} from '@fideleo/contracts';
import { PosMappingError, PostgresPosManagementRepository } from '@fideleo/database';
import { StaffAccessError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Injectable,
  Param,
  Put,
  Query,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Pool } from 'pg';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface BusinessPosOperations {
  listConnections(tenantId: string): Promise<BusinessPosConnectionListResponse>;
  detail(tenantId: string, connectionId: string): Promise<BusinessPosConnectionDetailResponse>;
  upsertStore(
    input: Parameters<PostgresPosManagementRepository['upsertStore']>[0],
  ): Promise<PosMappingResponse>;
  upsertMember(
    input: Parameters<PostgresPosManagementRepository['upsertMember']>[0],
  ): Promise<PosMappingResponse>;
}

@Injectable()
export class BusinessPosDependencies implements OnModuleDestroy, BusinessPosOperations {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  private readonly repository = new PostgresPosManagementRepository(this.pool);
  listConnections(tenantId: string) {
    return this.repository.listConnections(tenantId);
  }
  detail(tenantId: string, connectionId: string) {
    return this.repository.detail(tenantId, connectionId);
  }
  upsertStore(input: Parameters<PostgresPosManagementRepository['upsertStore']>[0]) {
    return this.repository.upsertStore(input);
  }
  upsertMember(input: Parameters<PostgresPosManagementRepository['upsertMember']>[0]) {
    return this.repository.upsertMember(input);
  }
  async onModuleDestroy() {
    await this.pool.end();
  }
}

function version(value: string | undefined): bigint | null {
  if (value === undefined) return null;
  const match = /^"([1-9][0-9]*)"$/u.exec(value);
  if (!match?.[1]) throw new Error('INVALID_VERSION');
  return BigInt(match[1]);
}

@Controller('business/pos')
@RequireSessionAudience('staff')
export class BusinessPosController {
  constructor(
    @Inject(BusinessPosDependencies) private readonly operations: BusinessPosOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  private async authorized(
    identity: AuthenticatedIdentity,
    tenantId: string,
    currentRequestId: string,
    sensitive = false,
  ) {
    if (!isUuid(tenantId))
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The tenant identifier is invalid.',
        currentRequestId,
      );
    try {
      return await this.authorization.authorize(identity, tenantId, 'tenant.manage', { sensitive });
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      throw error;
    }
  }

  @Get('connections')
  async connections(
    @Query('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ) {
    const currentRequestId = requestId(requestIdHeader);
    await this.authorized(identity, tenantId, currentRequestId);
    return this.operations.listConnections(tenantId);
  }

  @Get('connections/:connectionId')
  async detail(
    @Param('connectionId') connectionId: string,
    @Query('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ) {
    const currentRequestId = requestId(requestIdHeader);
    await this.authorized(identity, tenantId, currentRequestId);
    if (!isUuid(connectionId))
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The connection identifier is invalid.',
        currentRequestId,
      );
    return this.operations.detail(tenantId, connectionId);
  }

  @Put('store-mappings')
  async store(
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ) {
    const currentRequestId = requestId(requestIdHeader);
    try {
      const payload = parseUpsertPosStoreMappingRequest(body);
      const staff = await this.authorized(identity, payload.tenantId, currentRequestId, true);
      return await this.operations.upsertStore({
        ...payload,
        expectedVersion: version(ifMatch),
        actorRef: staff.actorRef,
        requestId: currentRequestId,
      });
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  @Put('member-mappings')
  async member(
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ) {
    const currentRequestId = requestId(requestIdHeader);
    try {
      const payload = parseUpsertPosMemberMappingRequest(body);
      const staff = await this.authorized(identity, payload.tenantId, currentRequestId, true);
      return await this.operations.upsertMember({
        ...payload,
        expectedVersion: version(ifMatch),
        actorRef: staff.actorRef,
        requestId: currentRequestId,
      });
    } catch (error) {
      return this.map(error, currentRequestId);
    }
  }

  private map(error: unknown, currentRequestId: string): never {
    if (error instanceof StaffAccessError || error instanceof AuthenticationError)
      return mapAccessError(error, currentRequestId);
    if (error instanceof PosMappingError) {
      const status = error.code === 'POS_MAPPING_VERSION_CONFLICT' ? 412 : 404;
      throw problem(status, error.code, 'POS mapping rejected', error.message, currentRequestId);
    }
    if (error instanceof Error && error.message === 'INVALID_VERSION')
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'If-Match is invalid.',
        currentRequestId,
      );
    if (error instanceof Error && error.name === 'ZodError')
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The POS mapping payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    throw error;
  }
}
