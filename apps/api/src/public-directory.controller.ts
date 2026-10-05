import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { Pool } from 'pg';
import { parseApiEnvironment } from '@fideleo/config';
import {
  directorySearchSchema,
  directoryTenantSaveSchema,
  directoryStoreSaveSchema,
} from '@fideleo/contracts';
import { DirectoryError, StaffAccessError } from '@fideleo/domain';
import { PostgresPublicDirectoryRepository } from '@fideleo/database';
import {
  AuthenticationError,
  CurrentIdentity,
  PublicRoute,
  type AuthenticatedIdentity,
} from './authentication';
import { StaffAuthorization, mapAccessError } from './staff-authorization';
import { isUuid, problem, requestId } from './problem';
@Injectable()
export class PublicDirectoryDependencies implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  readonly repository = new PostgresPublicDirectoryRepository(this.pool);
  async onModuleDestroy() {
    await this.pool.end();
  }
}
function fail(error: unknown, rid: string): never {
  if (error instanceof StaffAccessError || error instanceof AuthenticationError)
    return mapAccessError(error, rid);
  if (typeof error === 'object' && error !== null && 'issues' in error)
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Invalid directory request',
      'Check the directory fields.',
      rid,
    );
  if (error instanceof DirectoryError) {
    const statuses = {
      DIRECTORY_INVALID: 422,
      DIRECTORY_NOT_FOUND: 404,
      DIRECTORY_ACCESS_DENIED: 403,
      DIRECTORY_VERSION_CONFLICT: 412,
      DIRECTORY_UNAVAILABLE: 503,
    };
    throw problem(
      statuses[error.code],
      error.code,
      'Directory request rejected',
      'The requested directory operation is not available.',
      rid,
    );
  }
  throw error;
}
@Controller('public/directory')
@PublicRoute()
export class PublicDirectoryController {
  constructor(
    @Inject(PublicDirectoryDependencies) private readonly dependencies: PublicDirectoryDependencies,
  ) {}
  @Post('search')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async search(@Body() body: unknown, @Headers('x-request-id') header?: string) {
    try {
      return await this.dependencies.repository.search(directorySearchSchema.parse(body));
    } catch (e) {
      return fail(e, requestId(header));
    }
  }
  @Get('stores/:storeId')
  @Header('Cache-Control', 'no-store')
  async get(@Param('storeId') store: string, @Headers('x-request-id') header?: string) {
    try {
      if (!isUuid(store)) throw new DirectoryError('DIRECTORY_INVALID');
      return await this.dependencies.repository.get(store);
    } catch (e) {
      return fail(e, requestId(header));
    }
  }
}
@Controller('tenants/:tenantId/directory')
export class DirectorySettingsController {
  constructor(
    @Inject(PublicDirectoryDependencies) private readonly dependencies: PublicDirectoryDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  private async run<T>(
    tenant: string,
    identity: AuthenticatedIdentity,
    header: string | undefined,
    action: (staff: string, rid: string) => Promise<T>,
  ) {
    const rid = requestId(header);
    try {
      if (!isUuid(tenant)) throw new DirectoryError('DIRECTORY_INVALID');
      const actor = await this.authorization.authorizeTenantPermission(
        identity,
        tenant,
        'tenant.manage',
        { sensitive: true },
      );
      return await action(actor.access.membership.id, rid);
    } catch (e) {
      return fail(e, rid);
    }
  }
  @Get()
  @Header('Cache-Control', 'no-store')
  get(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, (staff) =>
      this.dependencies.repository.settings(tenant, staff),
    );
  }
  @Put()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  saveTenant(
    @Param('tenantId') tenant: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, async (staff, rid) => {
      const value = directoryTenantSaveSchema.parse(body);
      await this.dependencies.repository.saveTenant(
        tenant,
        staff,
        value.version,
        value.published,
        rid,
      );
      return { updated: true as const };
    });
  }
  @Put('stores/:storeId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  saveStore(
    @Param('tenantId') tenant: string,
    @Param('storeId') store: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, async (staff, rid) => {
      if (!isUuid(store)) throw new DirectoryError('DIRECTORY_INVALID');
      const value = directoryStoreSaveSchema.parse(body);
      await this.dependencies.repository.saveStore(
        tenant,
        staff,
        store,
        value.version,
        value.publication,
        rid,
      );
      return { updated: true as const };
    });
  }
}
