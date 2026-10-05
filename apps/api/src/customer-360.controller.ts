import { parseApiEnvironment } from '@fideleo/config';
import {
  customer360ListQuerySchema,
  customer360PageQuerySchema,
  createCustomerNoteSchema,
  editCustomerNoteSchema,
} from '@fideleo/contracts';
import { PostgresCustomer360Repository } from '@fideleo/database';
import { Customer360Error, StaffAccessError, assertStaffPermission } from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Pool } from 'pg';
import {
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

@Injectable()
export class Customer360Dependencies implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: parseApiEnvironment(process.env).DATABASE_URL,
  });
  readonly repository = new PostgresCustomer360Repository(
    this.pool,
    parseApiEnvironment(process.env).CRM_CURSOR_SECRET,
  );
  async onModuleDestroy() {
    await this.pool.end();
  }
}

@Controller('tenants/:tenantId/memberships')
@RequireSessionAudience('staff')
export class Customer360Controller {
  constructor(
    @Inject(Customer360Dependencies) private readonly dependencies: Customer360Dependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  private async run<T>(
    tenantId: string,
    identity: AuthenticatedIdentity,
    requestHeader: string | undefined,
    membershipId: string | undefined,
    crmRequired: boolean,
    sensitive: boolean,
    action: (crm: boolean, staffId: string, currentRequestId: string) => Promise<T>,
  ) {
    const currentRequestId = requestId(requestHeader);
    try {
      if (!isUuid(tenantId) || (membershipId !== undefined && !isUuid(membershipId)))
        throw new Customer360Error('CUSTOMER_360_INVALID');
      const context = await this.authorization.authorizeTenantPermission(
        identity,
        tenantId,
        'memberships.read',
        { sensitive },
      );
      assertStaffPermission(context.access, 'customers.read');
      const { role, allStores, id } = context.access.membership;
      const crm = (role === 'OWNER' || role === 'MANAGER') && allStores;
      if (crmRequired && !crm)
        throw new StaffAccessError('STAFF_ACCESS_DENIED', 'CRM permission is required.');
      return await action(crm, id, currentRequestId);
    } catch (error) {
      if (error instanceof Customer360Error) {
        const status =
          error.code === 'CUSTOMER_360_NOT_FOUND'
            ? 404
            : error.code === 'CUSTOMER_NOTE_CONFLICT'
              ? 409
              : 422;
        throw problem(
          status,
          error.code,
          'Customer 360 unavailable',
          'The requested Customer 360 operation could not be completed.',
          currentRequestId,
        );
      }
      if (typeof error === 'object' && error !== null && 'issues' in error)
        throw problem(
          422,
          'VALIDATION_FAILED',
          'Invalid Customer 360 request',
          'Check the bounded query or note fields.',
          currentRequestId,
          asValidationErrors(error),
        );
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501')
        throw problem(
          403,
          'STAFF_ACCESS_DENIED',
          'CRM permission denied',
          'Staff access is no longer authorized.',
          currentRequestId,
        );
      return mapAccessError(error, currentRequestId);
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Param('tenantId') tenantId: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      requestHeader,
      undefined,
      false,
      false,
      async (crm, staffId, rid) => {
        const parsed = customer360ListQuerySchema.parse(query);
        if (parsed.search && !isUuid(parsed.search))
          throw new Customer360Error('CUSTOMER_360_INVALID');
        return this.dependencies.repository.list(
          tenantId,
          crm,
          parsed,
          crm ? { staffId, requestId: rid, kind: 'CRM_LIST' } : undefined,
        );
      },
    );
  }
  @Post('search')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  search(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') header?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      header,
      undefined,
      false,
      false,
      async (crm, staffId, rid) => {
        const parsed = customer360ListQuerySchema.parse(body);
        if (!crm && parsed.search && !isUuid(parsed.search))
          throw new Customer360Error('CUSTOMER_360_INVALID');
        return this.dependencies.repository.list(
          tenantId,
          crm,
          parsed,
          crm ? { staffId, requestId: rid, kind: 'CRM_LIST' } : undefined,
        );
      },
    );
  }
  @Get(':membershipId/customer-360')
  @Header('Cache-Control', 'no-store')
  get(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      requestHeader,
      membershipId,
      false,
      false,
      (crm, staffId, rid) =>
        this.dependencies.repository.get(
          tenantId,
          membershipId,
          crm,
          crm ? { staffId, requestId: rid, kind: 'CRM_PROFILE', membershipId } : undefined,
        ),
    );
  }
  @Get(':membershipId/timeline')
  @Header('Cache-Control', 'no-store')
  timeline(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      requestHeader,
      membershipId,
      true,
      false,
      (_crm, staffId, rid) =>
        this.dependencies.repository.timeline(
          tenantId,
          membershipId,
          customer360PageQuerySchema.parse(query),
          { staffId, requestId: rid, kind: 'CRM_TIMELINE', membershipId },
        ),
    );
  }
  @Get(':membershipId/notes')
  @Header('Cache-Control', 'no-store')
  notes(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @Query() query: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      requestHeader,
      membershipId,
      true,
      false,
      (_crm, staffId, rid) =>
        this.dependencies.repository.notes(
          tenantId,
          membershipId,
          customer360PageQuerySchema.parse(query),
          { staffId, requestId: rid, kind: 'CRM_NOTES', membershipId },
        ),
    );
  }
  @Post(':membershipId/notes')
  @Header('Cache-Control', 'no-store')
  createNote(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      requestHeader,
      membershipId,
      true,
      true,
      (_crm, staffId, currentRequestId) =>
        this.dependencies.repository.writeNote(
          tenantId,
          membershipId,
          staffId,
          createCustomerNoteSchema.parse(body).body,
          currentRequestId,
        ),
    );
  }
  @Patch(':membershipId/notes/:noteId')
  @Header('Cache-Control', 'no-store')
  editNote(
    @Param('tenantId') tenantId: string,
    @Param('membershipId') membershipId: string,
    @Param('noteId') noteId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ) {
    return this.run(
      tenantId,
      identity,
      requestHeader,
      membershipId,
      true,
      true,
      (_crm, staffId, currentRequestId) => {
        if (!isUuid(noteId)) throw new Customer360Error('CUSTOMER_360_INVALID');
        const parsed = editCustomerNoteSchema.parse(body);
        return this.dependencies.repository.writeNote(
          tenantId,
          membershipId,
          staffId,
          parsed.body,
          currentRequestId,
          noteId,
          parsed.expectedRevision,
        );
      },
    );
  }
}
