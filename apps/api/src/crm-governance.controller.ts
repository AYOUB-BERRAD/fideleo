import { parseApiEnvironment } from '@fideleo/config';
import { crmPolicySchema } from '@fideleo/contracts';
import { CRM_EXPORT_MAX_BYTES, PostgresCrmGovernanceRepository } from '@fideleo/database';
import { CrmError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Post,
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
export class CrmGovernanceDependencies implements OnModuleDestroy {
  readonly environment = parseApiEnvironment(process.env);
  private readonly pool = new Pool({ connectionString: this.environment.DATABASE_URL });
  readonly repository = new PostgresCrmGovernanceRepository(this.pool, {
    accessSeconds: this.environment.CRM_EXPORT_ACCESS_TTL_SECONDS,
    maxRows: this.environment.CRM_EXPORT_MAX_ROWS,
  });
  readonly retentionDays = this.readRetention();
  private readRetention() {
    try {
      return crmPolicySchema.shape.retentionDays.parse(
        this.environment.CRM_RETENTION_POLICY_JSON
          ? JSON.parse(this.environment.CRM_RETENTION_POLICY_JSON)
          : { notes: null, noteRevisions: null, audit: null, exportMetadata: null },
      );
    } catch {
      throw new Error('Invalid CRM retention configuration.');
    }
  }
  async onModuleDestroy() {
    await this.pool.end();
  }
}
@Controller('tenants/:tenantId/crm')
@RequireSessionAudience('staff')
export class CrmGovernanceController {
  constructor(
    @Inject(CrmGovernanceDependencies) private readonly dependencies: CrmGovernanceDependencies,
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
      if (!isUuid(tenant)) throw new CrmError('CRM_INVALID');
      const context = await this.authorization.authorizeTenantPermission(
        identity,
        tenant,
        'customers.export',
        { sensitive: true },
      );
      return await action(context.access.membership.id, rid);
    } catch (error) {
      if (error instanceof CrmError) {
        const status = {
          CRM_INVALID: 422,
          CRM_NOT_FOUND: 404,
          CRM_ACCESS_CHANGED: 403,
          CRM_CONFLICT: 409,
          CRM_SOURCE_CHANGED: 412,
          CRM_EXPORT_EXPIRED: 410,
          CRM_EXPORT_NOT_READY: 409,
          CRM_EXPORT_LIMIT: 422,
          CRM_UNAVAILABLE: 503,
        };
        throw problem(
          status[error.code],
          error.code,
          'CRM operation unavailable',
          'The requested CRM operation could not be completed.',
          rid,
        );
      }
      if (typeof error === 'object' && error !== null && 'issues' in error)
        throw problem(
          422,
          'VALIDATION_FAILED',
          'Invalid CRM request',
          'Check the bounded request fields.',
          rid,
          asValidationErrors(error),
        );
      return mapAccessError(error, rid);
    }
  }
  @Get('policy')
  @Header('Cache-Control', 'no-store')
  policy(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, async (staff) => {
      const actor = await this.dependencies.repository.actor(tenant, staff);
      return crmPolicySchema.parse({
        exportAccessSeconds: this.dependencies.environment.CRM_EXPORT_ACCESS_TTL_SECONDS,
        maxRows: this.dependencies.environment.CRM_EXPORT_MAX_ROWS,
        maxBytes: CRM_EXPORT_MAX_BYTES,
        filePersistence: false,
        automaticDeletion: false,
        retentionStatus: 'PENDING_REVIEW',
        retentionDays: this.dependencies.retentionDays,
        canReadAudit: actor.role === 'OWNER',
      });
    });
  }
  @Post('exports')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  create(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, (staff, rid) => {
      if (!key || !isUuid(key)) throw new CrmError('CRM_INVALID');
      return this.dependencies.repository.create(tenant, staff, key, body, rid);
    });
  }
  @Get('exports')
  @Header('Cache-Control', 'no-store')
  list(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Query() query: unknown,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, (staff) =>
      this.dependencies.repository.list(tenant, staff, query),
    );
  }
  @Get('exports/:id')
  @Header('Cache-Control', 'no-store')
  get(
    @Param('tenantId') tenant: string,
    @Param('id') id: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, (staff) => {
      if (!isUuid(id)) throw new CrmError('CRM_INVALID');
      return this.dependencies.repository.get(tenant, staff, id);
    });
  }
  @Get('exports/:id/download')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  download(
    @Param('tenantId') tenant: string,
    @Param('id') id: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, async (staff, rid) => {
      if (!isUuid(id)) throw new CrmError('CRM_INVALID');
      const document = await this.dependencies.repository.download(tenant, staff, id, rid);
      reply.header(
        'Content-Disposition',
        `attachment; filename="fideleo-crm-${id.toLowerCase()}.json"`,
      );
      return document;
    });
  }
  @Get('audit')
  @Header('Cache-Control', 'no-store')
  audit(
    @Param('tenantId') tenant: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Query() query: unknown,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, (staff) =>
      this.dependencies.repository.audit(tenant, staff, query),
    );
  }
}
