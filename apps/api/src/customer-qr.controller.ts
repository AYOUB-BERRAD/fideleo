import { IssueCustomerQrToken, ResolveCustomerQrToken } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseBusinessQrResolutionRequest,
  type BusinessQrResolutionResponse,
  type CustomerQrTokenResponse,
} from '@fideleo/contracts';
import { PostgresCustomerQrRepository } from '@fideleo/database';
import {
  CustomerQrError,
  StaffAccessError,
  type Customer,
  type QrResolution,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Post,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface CustomerQrOperations {
  issue(customer: Customer): Promise<{ token: string; expiresAt: Date }>;
  resolve(input: {
    token: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
  }): Promise<QrResolution>;
}

@Injectable()
export class CustomerQrDependencies implements CustomerQrOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly issueQrToken: IssueCustomerQrToken;
  private readonly resolveQrToken: ResolveCustomerQrToken;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    const dependencies = {
      repository: new PostgresCustomerQrRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.issueQrToken = new IssueCustomerQrToken(dependencies);
    this.resolveQrToken = new ResolveCustomerQrToken(dependencies);
  }

  issue(customer: Customer): Promise<{ token: string; expiresAt: Date }> {
    return this.issueQrToken.execute(customer);
  }

  resolve(input: Parameters<CustomerQrOperations['resolve']>[0]): Promise<QrResolution> {
    return this.resolveQrToken.execute(input);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function mapQrError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof CustomerQrError)) throw error;
  if (error.code === 'QR_SCOPE_INVALID') {
    throw problem(
      403,
      error.code,
      'QR resolution denied',
      'The authenticated staff identity cannot resolve a QR in this scope.',
      currentRequestId,
    );
  }
  if (error.code === 'QR_TOKEN_INVALID') {
    throw problem(
      409,
      error.code,
      'QR token invalid',
      'The QR token cannot be resolved.',
      currentRequestId,
    );
  }
  throw problem(
    409,
    error.code,
    'QR operation rejected',
    'The QR operation cannot be completed.',
    currentRequestId,
  );
}

@Controller('me/qr-tokens')
@RequireSessionAudience('customer')
export class CustomerQrTokensController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(CustomerQrDependencies) private readonly qr: CustomerQrOperations,
  ) {}

  @Post()
  async issue(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerQrTokenResponse> {
    const currentRequestId = requestId(requestIdHeader);
    try {
      const issued = await this.qr.issue(await this.customers.current(identity));
      return { token: issued.token, expiresAt: issued.expiresAt.toISOString() };
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof StaffAccessError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapQrError(error, currentRequestId);
    }
  }
}

@Controller('business/qr-resolutions')
@RequireSessionAudience('staff')
export class BusinessQrResolutionsController {
  constructor(
    @Inject(CustomerQrDependencies) private readonly qr: CustomerQrOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  @HttpCode(200)
  async resolve(
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessQrResolutionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let payload;
    try {
      payload = parseBusinessQrResolutionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The QR resolution payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }

    try {
      const staff = await this.authorization.authorize(identity, payload.tenantId, 'qr.resolve', {
        storeId: payload.storeId,
        sensitive: true,
      });
      const resolution = await this.qr.resolve({
        ...payload,
        staffMembershipId: staff.access.membership.id,
      });
      if (resolution.status === 'MEMBERSHIP_REQUIRED') {
        return {
          resolutionId: resolution.resolutionId,
          status: resolution.status,
          expiresAt: resolution.expiresAt.toISOString(),
        };
      }
      return {
        resolutionId: resolution.resolutionId,
        status: resolution.status,
        membershipId: resolution.membershipId!,
        membershipStatus: resolution.membershipStatus!,
        expiresAt: resolution.expiresAt.toISOString(),
      };
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof StaffAccessError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapQrError(error, currentRequestId);
    }
  }
}
