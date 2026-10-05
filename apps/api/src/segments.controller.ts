import { parseApiEnvironment } from '@fideleo/config';
import { PostgresSegmentRepository } from '@fideleo/database';
import { SegmentError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Header,
  HttpCode,
  Headers,
  Inject,
  Injectable,
  Param,
  Query,
  Res,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Pool } from 'pg';
import {
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

@Injectable()
export class SegmentDependencies implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  readonly repository = new PostgresSegmentRepository(this.pool);
  async onModuleDestroy() {
    await this.pool.end();
  }
}
@Controller('tenants/:tenantId/segments')
@RequireSessionAudience('staff')
export class SegmentsController {
  constructor(
    @Inject(SegmentDependencies) private readonly dependencies: SegmentDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  private async run<T>(
    tenant: string,
    identity: AuthenticatedIdentity,
    header: string | undefined,
    sensitive: boolean,
    action: (staff: string, requestId: string) => Promise<T>,
  ) {
    const currentRequestId = requestId(header);
    try {
      if (!isUuid(tenant)) throw new SegmentError('SEGMENT_INVALID');
      const context = await this.authorization.authorizeTenantPermission(
        identity,
        tenant,
        'customers.read',
        { sensitive },
      );
      return await action(context.access.membership.id, currentRequestId);
    } catch (error) {
      if (error instanceof SegmentError) {
        const statuses = {
          SEGMENT_INVALID: 422,
          SEGMENT_NOT_FOUND: 404,
          SEGMENT_CONFLICT: 409,
          SEGMENT_VERSION_CONFLICT: 412,
          SEGMENT_PREVIEW_CHANGED: 409,
          SEGMENT_SCOPE_DENIED: 403,
          SEGMENT_PREVIEW_UNAVAILABLE: 503,
        };
        throw problem(
          statuses[error.code],
          error.code,
          'Segment unavailable',
          'The segment operation could not be completed.',
          currentRequestId,
        );
      }
      if (typeof error === 'object' && error !== null && 'issues' in error)
        throw problem(
          422,
          'VALIDATION_FAILED',
          'Invalid segment',
          'Check the bounded segment criteria.',
          currentRequestId,
          asValidationErrors(error),
        );
      return mapAccessError(error, currentRequestId);
    }
  }
  @Get('capabilities')
  @Header('Cache-Control', 'no-store')
  capabilities(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, false, (staff) =>
      this.dependencies.repository.capabilities(tenant, staff),
    );
  }
  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Param('tenantId') tenant: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, false, (staff) =>
      this.dependencies.repository.list(tenant, staff, query),
    );
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(
    @Param('tenantId') tenant: string,
    @Param('id') id: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, false, async (staff) => {
      if (!isUuid(id)) throw new SegmentError('SEGMENT_INVALID');
      const value = await this.dependencies.repository.get(tenant, staff, id);
      reply.header('ETag', `"${value.version}"`);
      return value;
    });
  }
  @Post()
  @Header('Cache-Control', 'no-store')
  create(
    @Param('tenantId') tenant: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, true, async (staff) => {
      const value = await this.dependencies.repository.save(tenant, staff, body);
      reply.header('ETag', `"${value.version}"`);
      return value;
    });
  }
  @Put(':id')
  @Header('Cache-Control', 'no-store')
  update(
    @Param('tenantId') tenant: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('if-match') match?: string,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, true, async (staff) => {
      if (
        !isUuid(id) ||
        !match ||
        !/^"[1-9][0-9]{0,9}"$/u.test(match) ||
        Number(match.slice(1, -1)) > 2147483647
      )
        throw new SegmentError('SEGMENT_INVALID');
      const value = await this.dependencies.repository.save(
        tenant,
        staff,
        body,
        id,
        Number(match.slice(1, -1)),
      );
      reply.header('ETag', `"${value.version}"`);
      return value;
    });
  }
  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  preview(
    @Param('tenantId') tenant: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, false, (staff, rid) =>
      this.dependencies.repository.preview(tenant, staff, body, rid),
    );
  }
}
