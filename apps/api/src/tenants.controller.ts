import { randomUUID } from 'node:crypto';
import { CreateTenantForStaff, SuspendTenant } from '@fideleo/application';
import { parseCreateTenantRequest, type TenantResponse } from '@fideleo/contracts';
import {
  PostgresStaffTenantOnboardingRepository,
  PostgresTenantRepository,
} from '@fideleo/database';
import { StaffAccessError, TenantError, type Tenant } from '@fideleo/domain';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Post,
} from '@nestjs/common';
import { parseApiEnvironment } from '@fideleo/config';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

function toResponse(tenant: Tenant): TenantResponse {
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    status: tenant.status,
    locale: tenant.locale,
    brandConfiguration: tenant.brandConfiguration,
    createdAt: tenant.createdAt.toISOString(),
    updatedAt: tenant.updatedAt.toISOString(),
    suspendedAt: tenant.suspendedAt?.toISOString() ?? null,
  };
}

function mapTenantError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof TenantError)) throw error;
  if (error.code === 'TENANT_SLUG_CONFLICT') {
    throw problem(409, error.code, 'Tenant slug conflict', error.message, currentRequestId);
  }
  if (error.code === 'TENANT_NOT_FOUND') {
    throw problem(404, error.code, 'Tenant not found', error.message, currentRequestId);
  }
  throw problem(422, error.code, 'Tenant operation rejected', error.message, currentRequestId);
}

@Injectable()
export class TenantDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly createTenant: CreateTenantForStaff;
  readonly suspendTenant: SuspendTenant;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    const dependencies = {
      repository: new PostgresTenantRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.createTenant = new CreateTenantForStaff({
      ...dependencies,
      repository: new PostgresStaffTenantOnboardingRepository(this.pool),
    });
    this.suspendTenant = new SuspendTenant(dependencies);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('tenants')
export class TenantsController {
  constructor(
    @Inject(TenantDependencies) private readonly dependencies: TenantDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  async create(
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<TenantResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let command;
    try {
      command = parseCreateTenantRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The tenant payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }

    try {
      const result = await this.dependencies.createTenant.execute(
        { ...command, identity },
        currentRequestId,
      );
      return toResponse(result.tenant);
    } catch (error) {
      if (error instanceof StaffAccessError) return mapAccessError(error, currentRequestId);
      return mapTenantError(error, currentRequestId);
    }
  }

  @Post(':tenantId/suspension')
  @HttpCode(200)
  async suspend(
    @Param('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<TenantResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(tenantId)) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The tenant identifier is invalid.',
        currentRequestId,
        [{ path: 'tenantId', code: 'INVALID_UUID' }],
      );
    }

    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'tenant.manage', {
        sensitive: true,
      });
      return toResponse(
        await this.dependencies.suspendTenant.execute(tenantId, {
          requestId: currentRequestId,
          actorRef: staff.actorRef,
        }),
      );
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapTenantError(error, currentRequestId);
    }
  }
}
