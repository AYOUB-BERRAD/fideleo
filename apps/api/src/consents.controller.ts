import { ListMyCurrentConsents, RecordMyConsentDecision } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  consentChannelSchema,
  parseRecordConsentDecisionRequest,
  type ConsentPolicyListResponse,
  type CurrentConsentListResponse,
  type CurrentConsentResponse,
} from '@fideleo/contracts';
import { PostgresConsentRepository } from '@fideleo/database';
import {
  ConsentError,
  currentConsentPolicies,
  type ConsentChannel,
  type ConsentDecision,
  type Customer,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Put,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

export interface ConsentOperations {
  record(
    customer: Customer,
    membershipId: string,
    command: { channel: ConsentChannel; decision: 'GRANTED' | 'DENIED'; policyVersion: string },
  ): Promise<ConsentDecision>;
  list(customer: Customer, membershipId: string): Promise<ConsentDecision[]>;
}

@Injectable()
export class ConsentDependencies implements ConsentOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly recordMyConsent: RecordMyConsentDecision;
  private readonly listMyConsents: ListMyCurrentConsents;

  constructor() {
    this.pool = new Pool({ connectionString: parseApiEnvironment(process.env).DATABASE_URL });
    const repository = new PostgresConsentRepository(this.pool);
    this.recordMyConsent = new RecordMyConsentDecision({ repository, newId: randomUUID });
    this.listMyConsents = new ListMyCurrentConsents(repository);
  }

  record(
    customer: Customer,
    membershipId: string,
    command: { channel: ConsentChannel; decision: 'GRANTED' | 'DENIED'; policyVersion: string },
  ): Promise<ConsentDecision> {
    return this.recordMyConsent.execute(customer, membershipId, command);
  }

  list(customer: Customer, membershipId: string): Promise<ConsentDecision[]> {
    return this.listMyConsents.execute(customer, membershipId);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function consentResponse(value: ConsentDecision): CurrentConsentResponse {
  return {
    channel: value.channel,
    decision: value.decision,
    policyVersion: value.policyVersion,
    recordedAt: value.recordedAt.toISOString(),
  };
}

function mapConsentError(error: unknown, currentRequestId: string): never {
  if (!(error instanceof ConsentError)) throw error;
  const status =
    error.code === 'CONSENT_NOT_FOUND' ? 404 : error.code === 'CONSENT_INVALID' ? 422 : 409;
  throw problem(
    status,
    error.code,
    status === 404
      ? 'Membership not found'
      : status === 422
        ? 'Consent request invalid'
        : 'Consent decision rejected',
    error.message,
    currentRequestId,
  );
}

@Controller('me/consent-policies')
@RequireSessionAudience('customer')
export class CustomerConsentPoliciesController {
  @Get()
  list(): ConsentPolicyListResponse {
    return { items: currentConsentPolicies() };
  }
}

@Controller('me/memberships/:membershipId/consents')
@RequireSessionAudience('customer')
export class CustomerConsentsController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(ConsentDependencies) private readonly consents: ConsentOperations,
  ) {}

  private validateMembershipId(membershipId: string, currentRequestId: string): void {
    if (!isUuid(membershipId)) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The Membership identifier is invalid.',
        currentRequestId,
        [{ path: 'membershipId', code: 'INVALID_UUID' }],
      );
    }
  }

  @Get()
  async list(
    @Param('membershipId') membershipId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CurrentConsentListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    this.validateMembershipId(membershipId, currentRequestId);
    try {
      const customer = await this.customers.current(identity);
      return {
        items: (await this.consents.list(customer, membershipId)).map(consentResponse),
      };
    } catch (error) {
      try {
        return mapAccessError(error, currentRequestId);
      } catch (mapped) {
        return mapConsentError(mapped, currentRequestId);
      }
    }
  }

  @Put(':channel')
  @HttpCode(200)
  async record(
    @Param('membershipId') membershipId: string,
    @Param('channel') channelValue: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CurrentConsentResponse> {
    const currentRequestId = requestId(requestIdHeader);
    this.validateMembershipId(membershipId, currentRequestId);
    let channel: ConsentChannel;
    let command;
    try {
      channel = consentChannelSchema.parse(channelValue);
      command = parseRecordConsentDecisionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The consent channel or decision payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const customer = await this.customers.current(identity);
      return consentResponse(
        await this.consents.record(customer, membershipId, { channel, ...command }),
      );
    } catch (error) {
      try {
        return mapAccessError(error, currentRequestId);
      } catch (mapped) {
        return mapConsentError(mapped, currentRequestId);
      }
    }
  }
}
