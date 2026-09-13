import { randomUUID } from 'node:crypto';
import { CreateTenant, SuspendTenant } from '@fideleo/application';
import { parseCreateTenantRequest, type TenantResponse } from '@fideleo/contracts';
import { PostgresTenantRepository } from '@fideleo/database';
import { TenantError, type Tenant } from '@fideleo/domain';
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
import { Pool } from 'pg';
import { ProblemException, type ProblemDetail } from './problem';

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

function requestId(header: string | undefined): string {
  return header &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(header)
    ? header
    : randomUUID();
}

function problem(
  status: number,
  code: string,
  title: string,
  detail: string,
  currentRequestId: string,
  errors?: ProblemDetail['errors'],
): ProblemException {
  return new ProblemException({
    type: `https://fideleo.dev/problems/${code.toLowerCase().replaceAll('_', '-')}`,
    title,
    status,
    code,
    detail,
    instance: '',
    requestId: currentRequestId,
    ...(errors ? { errors } : {}),
  });
}

function asValidationErrors(error: unknown): ProblemDetail['errors'] {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('issues' in error) ||
    !Array.isArray(error.issues)
  ) {
    return [{ path: '$', code: 'INVALID_VALUE' }];
  }
  return error.issues.map((issue: unknown) => {
    if (typeof issue !== 'object' || issue === null) return { path: '$', code: 'INVALID_VALUE' };
    const path = 'path' in issue && Array.isArray(issue.path) ? issue.path.join('.') : '$';
    const code =
      'code' in issue && typeof issue.code === 'string'
        ? issue.code.toUpperCase()
        : 'INVALID_VALUE';
    return { path: path || '$', code };
  });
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
  readonly createTenant: CreateTenant;
  readonly suspendTenant: SuspendTenant;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = new Pool({ connectionString: environment.DATABASE_URL });
    const dependencies = {
      repository: new PostgresTenantRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.createTenant = new CreateTenant(dependencies);
    this.suspendTenant = new SuspendTenant(dependencies);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('tenants')
export class TenantsController {
  constructor(@Inject(TenantDependencies) private readonly dependencies: TenantDependencies) {}

  @Post()
  async create(
    @Body() body: unknown,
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
      // FID-21 will replace this truthful technical actor with the authenticated staff reference.
      return toResponse(
        await this.dependencies.createTenant.execute(command, {
          requestId: currentRequestId,
          actorRef: 'system:tenant-onboarding-api',
        }),
      );
    } catch (error) {
      return mapTenantError(error, currentRequestId);
    }
  }

  @Post(':tenantId/suspension')
  @HttpCode(200)
  async suspend(
    @Param('tenantId') tenantId: string,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<TenantResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(tenantId)
    ) {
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
      return toResponse(
        await this.dependencies.suspendTenant.execute(tenantId, {
          requestId: currentRequestId,
          actorRef: 'system:tenant-onboarding-api',
        }),
      );
    } catch (error) {
      return mapTenantError(error, currentRequestId);
    }
  }
}
