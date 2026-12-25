import {
  CloseCustomer,
  DownloadCustomerExport,
  EraseCustomer,
  RequestCustomerExport,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import type {
  CustomerDataExportResponse,
  CustomerExportGrantResponse,
  CustomerLifecycleResponse,
} from '@fideleo/contracts';
import { PostgresCustomerDataRightsRepository } from '@fideleo/database';
import {
  CustomerDataRightsError,
  type Customer,
  type CustomerDataExport,
  type CustomerExportGrant,
} from '@fideleo/domain';
import {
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
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  SESSION_AUTHENTICATOR,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { isUuid, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

export interface CustomerDataRightsOperations {
  requestExport(customer: Customer): Promise<CustomerExportGrant>;
  downloadExport(customer: Customer, exportId: string): Promise<CustomerDataExport>;
  close(customer: Customer, identity: AuthenticatedIdentity): Promise<Customer>;
  erase(customer: Customer): Promise<Customer>;
}

@Injectable()
export class CustomerDataRightsDependencies
  implements CustomerDataRightsOperations, OnModuleDestroy
{
  private readonly pool: Pool;
  private readonly request: RequestCustomerExport;
  private readonly download: DownloadCustomerExport;
  private readonly closure: CloseCustomer;
  private readonly erasure: EraseCustomer;

  constructor(
    @Inject(SESSION_AUTHENTICATOR) private readonly sessions: SessionAuthenticator,
    @Inject(CustomerSessionDependencies) customers: CustomerSessionDependencies,
  ) {
    this.pool = apiPool(parseApiEnvironment(process.env));
    const dependencies = {
      repository: new PostgresCustomerDataRightsRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.request = new RequestCustomerExport(dependencies);
    this.download = new DownloadCustomerExport(dependencies);
    this.closure = new CloseCustomer(dependencies);
    this.erasure = new EraseCustomer(dependencies, customers);
  }

  requestExport(customer: Customer): Promise<CustomerExportGrant> {
    return this.request.execute(customer);
  }

  downloadExport(customer: Customer, exportId: string): Promise<CustomerDataExport> {
    return this.download.execute(customer, exportId);
  }

  close(customer: Customer, identity: AuthenticatedIdentity): Promise<Customer> {
    return this.closure.execute(customer, () => this.sessions.revoke(identity));
  }

  erase(customer: Customer): Promise<Customer> {
    return this.erasure.execute(customer);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function mapDataRightsError(error: unknown, currentRequestId: string): never {
  if (error instanceof AuthenticationError) return mapAccessError(error, currentRequestId);
  if (!(error instanceof CustomerDataRightsError)) return mapAccessError(error, currentRequestId);
  const status = error.code === 'CUSTOMER_EXPORT_UNAVAILABLE' ? 404 : 409;
  throw problem(
    status,
    error.code,
    status === 404 ? 'Customer export unavailable' : 'Customer data-right operation rejected',
    error.message,
    currentRequestId,
  );
}

function exportDecision(
  decision: CustomerDataExport['memberships'][number]['consentHistory'][number],
) {
  return {
    decisionId: decision.id,
    decision: decision.decision,
    policyVersion: decision.policyVersion,
    policyText: decision.policyText,
    source: decision.source,
    sequence: decision.decisionSequence,
    recordedAt: decision.recordedAt.toISOString(),
  };
}

function membership(value: CustomerDataExport['memberships'][number]) {
  return {
    membershipId: value.membership.id,
    tenantId: value.membership.tenantId,
    status: value.membership.status,
    createdAt: value.membership.createdAt.toISOString(),
    updatedAt: value.membership.updatedAt.toISOString(),
    suspendedAt: value.membership.suspendedAt?.toISOString() ?? null,
    closedAt: value.membership.closedAt?.toISOString() ?? null,
    reactivatedAt: value.membership.reactivatedAt?.toISOString() ?? null,
    // Contrat v1 : consentHistory garde le canal EMAIL ; WALLET (FID-88) a son propre historique.
    consentHistory: value.consentHistory
      .filter((decision) => decision.channel === 'EMAIL')
      .map((decision) => ({ ...exportDecision(decision), channel: 'EMAIL' as const })),
    walletConsentHistory: value.consentHistory
      .filter((decision) => decision.channel === 'WALLET')
      .map(exportDecision),
  };
}

function exportResponse(value: CustomerDataExport): CustomerDataExportResponse {
  return {
    schemaVersion: value.schemaVersion,
    exportedAt: value.exportedAt.toISOString(),
    customer: {
      id: value.customer.id,
      verifiedEmail: value.customer.verifiedEmail,
      emailVerifiedAt: value.customer.emailVerifiedAt.toISOString(),
      status: value.customer.status,
      createdAt: value.customer.createdAt.toISOString(),
      updatedAt: value.customer.updatedAt.toISOString(),
      closedAt: value.customer.closedAt?.toISOString() ?? null,
    },
    memberships: value.memberships.map(membership),
  };
}

@Controller('me')
@RequireSessionAudience('customer')
export class CustomerDataRightsController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(CustomerDataRightsDependencies) private readonly rights: CustomerDataRightsOperations,
  ) {}

  @Post('exports')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async requestExport(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerExportGrantResponse> {
    const currentRequestId = requestId(requestIdHeader);
    try {
      const grant = await this.rights.requestExport(await this.customers.current(identity));
      return {
        exportId: grant.id,
        downloadUrl: `/v1/me/exports/${grant.id}`,
        expiresAt: grant.expiresAt.toISOString(),
      };
    } catch (error) {
      return mapDataRightsError(error, currentRequestId);
    }
  }

  @Get('exports/:exportId')
  @Header('Cache-Control', 'no-store')
  async downloadExport(
    @Param('exportId') exportId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerDataExportResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(exportId)) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The Customer export identifier is invalid.',
        currentRequestId,
        [{ path: 'exportId', code: 'INVALID_UUID' }],
      );
    }
    try {
      const customer = await this.customers.current(identity);
      return exportResponse(await this.rights.downloadExport(customer, exportId));
    } catch (error) {
      return mapDataRightsError(error, currentRequestId);
    }
  }

  @Post('closure')
  @HttpCode(200)
  async close(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerLifecycleResponse> {
    const currentRequestId = requestId(requestIdHeader);
    try {
      const customer = await this.customers.current(identity, { allowClosed: true });
      await this.rights.close(customer, identity);
      return { status: 'CLOSED' };
    } catch (error) {
      return mapDataRightsError(error, currentRequestId);
    }
  }

  @Post('erasure')
  @HttpCode(200)
  async erase(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerLifecycleResponse> {
    const currentRequestId = requestId(requestIdHeader);
    try {
      const customer = await this.customers.current(identity, { allowClosed: true });
      await this.rights.erase(customer);
      return { status: 'CLOSED' };
    } catch (error) {
      return mapDataRightsError(error, currentRequestId);
    }
  }
}
