import { parseApiEnvironment } from '@fideleo/config';
import { campaignActionSchema } from '@fideleo/contracts';
import { PostgresCampaignRepository } from '@fideleo/database';
import { CampaignError } from '@fideleo/domain';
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
export class CampaignDependencies implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  readonly repository = new PostgresCampaignRepository(this.pool);
  async onModuleDestroy() {
    await this.pool.end();
  }
}
@Controller('tenants/:tenantId/campaigns')
@RequireSessionAudience('staff')
export class CampaignsController {
  constructor(
    @Inject(CampaignDependencies) private readonly dependencies: CampaignDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}
  private async run<T>(
    tenant: string,
    identity: AuthenticatedIdentity,
    header: string | undefined,
    sensitive: boolean,
    action: (staff: string) => Promise<T>,
    permission: 'campaigns.approve' | 'campaigns.send' = 'campaigns.approve',
  ) {
    const rid = requestId(header);
    try {
      if (!isUuid(tenant)) throw new CampaignError('CAMPAIGN_INVALID');
      const context = await this.authorization.authorizeTenantPermission(
        identity,
        tenant,
        permission,
        { sensitive },
      );
      return await action(context.access.membership.id);
    } catch (error) {
      if (error instanceof CampaignError) {
        const status = {
          CAMPAIGN_INVALID: 422,
          CAMPAIGN_NOT_FOUND: 404,
          CAMPAIGN_ACCESS_DENIED: 403,
          CAMPAIGN_VERSION_CONFLICT: 412,
          CAMPAIGN_SOURCE_CHANGED: 409,
          CAMPAIGN_STATE_CONFLICT: 409,
          CAMPAIGN_AUDIENCE_LIMIT: 422,
          CAMPAIGN_UNAVAILABLE: 503,
        }[error.code];
        throw problem(
          status,
          error.code,
          'Campaign unavailable',
          'The internal campaign operation could not be completed.',
          rid,
        );
      }
      if (typeof error === 'object' && error !== null && 'issues' in error)
        throw problem(
          422,
          'VALIDATION_FAILED',
          'Invalid campaign',
          'Check campaign content, segment and schedule.',
          rid,
          asValidationErrors(error),
        );
      return mapAccessError(error, rid);
    }
  }
  private expected(id: string, match: string | undefined) {
    if (
      !isUuid(id) ||
      !match ||
      !/^"[1-9][0-9]{0,9}"$/u.test(match) ||
      Number(match.slice(1, -1)) > 2147483647
    )
      throw new CampaignError('CAMPAIGN_INVALID');
    return Number(match.slice(1, -1));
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
      if (!isUuid(id)) throw new CampaignError('CAMPAIGN_INVALID');
      const value = await this.dependencies.repository.get(tenant, staff, id);
      reply.header('ETag', `"${value.revision}"`);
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
    @Headers('idempotency-key') key?: string,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(tenant, identity, header, true, async (staff) => {
      if (!key || !isUuid(key)) throw new CampaignError('CAMPAIGN_INVALID');
      const value = await this.dependencies.repository.save(
        tenant,
        staff,
        key.toLowerCase(),
        0,
        body,
      );
      reply.header('ETag', `"${value.revision}"`);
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
      const value = await this.dependencies.repository.save(
        tenant,
        staff,
        id,
        this.expected(id, match),
        body,
      );
      reply.header('ETag', `"${value.revision}"`);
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
    return this.run(tenant, identity, header, false, (staff) =>
      this.dependencies.repository.preview(tenant, staff, body),
    );
  }
  @Post(':id/:action')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  action(
    @Param('tenantId') tenant: string,
    @Param('id') id: string,
    @Param('action') action: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('if-match') match?: string,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(
      tenant,
      identity,
      header,
      true,
      async (staff) => {
        const revision = this.expected(id, match);
        campaignActionSchema.parse(body ?? {});
        if (!['approve', 'schedule', 'pause'].includes(action))
          throw new CampaignError('CAMPAIGN_NOT_FOUND');
        const value =
          action === 'approve'
            ? await this.dependencies.repository.approve(tenant, staff, id, revision)
            : await this.dependencies.repository.transition(
                tenant,
                staff,
                id,
                revision,
                action === 'schedule' ? 'SCHEDULE' : 'PAUSE',
              );
        reply.header('ETag', `"${value.revision}"`);
        return value;
      },
      action === 'schedule' ? 'campaigns.send' : 'campaigns.approve',
    );
  }
}
