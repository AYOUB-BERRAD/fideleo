import { CustomerContactError, CustomerContacts } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  customerContactStatuses,
  importCustomerContactsRequestSchema,
  updateCustomerContactRequestSchema,
  type CustomerContact,
  type CustomerContactsResponse,
  type CustomerContactStatus,
  type ImportCustomerContactsResponse,
} from '@fideleo/contracts';
import { PostgresCustomerContactRepository } from '@fideleo/database';
import { StaffAccessError, type CustomerContactRecord } from '@fideleo/domain';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { apiPool } from './database-pool';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

@Injectable()
export class CustomerContactsDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly contacts: CustomerContacts;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    this.contacts = new CustomerContacts({
      repository: new PostgresCustomerContactRepository(this.pool),
      enabled: environment.CUSTOMER_IMPORT_ENABLED,
      now: () => new Date(),
      newId: randomUUID,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function contactResponse(contact: CustomerContactRecord): CustomerContact {
  return {
    id: contact.id,
    name: contact.name,
    phone: contact.phone,
    status: contact.status,
    importedAt: contact.importedAt.toISOString(),
    invitedAt: contact.invitedAt?.toISOString() ?? null,
    expiresAt: contact.expiresAt?.toISOString() ?? null,
  };
}

const refusals = {
  CUSTOMER_IMPORT_DISABLED: [
    409,
    'Customer import is closed',
    'Importing and inviting customers is not enabled on this server.',
  ],
  CUSTOMER_CONTACT_LIMIT_REACHED: [
    409,
    'Too many imported contacts',
    'The business already keeps the maximum number of imported contacts.',
  ],
  CUSTOMER_CONTACT_NOT_FOUND: [404, 'Contact not found', 'The contact does not exist anymore.'],
} as const;

/** Liste de clients importée par le commerçant, à inviter (FID-107, ADR-025). */
@Controller('tenants/:tenantId/customer-contacts')
@RequireSessionAudience('staff')
export class CustomerContactsController {
  constructor(
    @Inject(CustomerContactsDependencies)
    private readonly dependencies: CustomerContactsDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Param('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Query('status') status: string = 'PENDING',
    @Query('cursor') cursor?: string,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerContactsResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!customerContactStatuses.includes(status as CustomerContactStatus))
      this.invalid(currentRequestId, 'The status is invalid.');
    if (cursor !== undefined && !/^\d{1,18}$/u.test(cursor))
      this.invalid(currentRequestId, 'The cursor is invalid.');
    return this.authorized(identity, tenantId, currentRequestId, async () => {
      const page = await this.dependencies.contacts.list({
        tenantId,
        status: status as CustomerContactStatus,
        cursor: cursor ?? null,
      });
      return {
        tenantId,
        enabled: this.dependencies.contacts.enabled,
        counts: page.counts,
        items: page.items.map(contactResponse),
        nextCursor: page.nextCursor,
      };
    });
  }

  @Post('imports')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async import(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<ImportCustomerContactsResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const parsed = importCustomerContactsRequestSchema.safeParse(body);
    if (!parsed.success)
      return this.invalid(currentRequestId, 'The contact list is invalid.', parsed.error);
    return this.authorized(identity, tenantId, currentRequestId, (staffMembershipId) =>
      this.dependencies.contacts.import({ tenantId, staffMembershipId, ...parsed.data }),
    );
  }

  @Patch(':contactId')
  @Header('Cache-Control', 'no-store')
  async update(
    @Param('tenantId') tenantId: string,
    @Param('contactId') contactId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerContact> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(contactId)) this.invalid(currentRequestId, 'The contact identifier is invalid.');
    const parsed = updateCustomerContactRequestSchema.safeParse(body);
    if (!parsed.success)
      return this.invalid(currentRequestId, 'The status is invalid.', parsed.error);
    return this.authorized(identity, tenantId, currentRequestId, async () =>
      contactResponse(
        await this.dependencies.contacts.setStatus({ tenantId, contactId, ...parsed.data }),
      ),
    );
  }

  @Delete(':contactId')
  @HttpCode(204)
  async remove(
    @Param('tenantId') tenantId: string,
    @Param('contactId') contactId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<void> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(contactId)) this.invalid(currentRequestId, 'The contact identifier is invalid.');
    await this.authorized(identity, tenantId, currentRequestId, () =>
      this.dependencies.contacts.remove({ tenantId, contactId }),
    );
  }

  @Delete()
  @HttpCode(204)
  async clear(
    @Param('tenantId') tenantId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<void> {
    await this.authorized(identity, tenantId, requestId(requestIdHeader), () =>
      this.dependencies.contacts.clear(tenantId),
    );
  }

  private invalid(currentRequestId: string, detail: string, error?: unknown): never {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      detail,
      currentRequestId,
      error === undefined ? undefined : asValidationErrors(error),
    );
  }

  /** Données nominatives du commerce entier : propriétaire ou manager, tous magasins. */
  private async authorized<T>(
    identity: AuthenticatedIdentity,
    tenantId: string,
    currentRequestId: string,
    operation: (staffMembershipId: string) => Promise<T>,
  ): Promise<T> {
    if (!isUuid(tenantId)) this.invalid(currentRequestId, 'The tenant identifier is invalid.');
    try {
      const context = await this.authorization.authorize(identity, tenantId, 'memberships.manage');
      return await operation(context.access.membership.id);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      if (error instanceof CustomerContactError) {
        const [status, title, detail] = refusals[error.code];
        throw problem(status, error.code, title, detail, currentRequestId);
      }
      throw error;
    }
  }
}
