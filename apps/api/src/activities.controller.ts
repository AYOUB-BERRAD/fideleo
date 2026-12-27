import { RecordActivity, type ActivityResult } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import { parseRecordActivityRequest, type ActivityResponse } from '@fideleo/contracts';
import {
  AsyncReliabilityError,
  PostgresActivityCommandGateway,
  readReadyReward,
} from '@fideleo/database';
import {
  ActivityError,
  counterVisitPolicy,
  LoyaltyLedgerError,
  StaffAccessError,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Post,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

export interface ActivityOperations {
  execute(command: Parameters<RecordActivity['execute']>[0]): Promise<{
    replayed: boolean;
    result: ActivityResult;
  }>;
  /** Récompense accessible après le passage, pour prévenir le caissier (FID-99). */
  readyReward?(
    tenantId: string,
    membershipId: string,
  ): Promise<{ name: string; costUnits: bigint } | null>;
}

@Injectable()
export class ActivityDependencies implements OnModuleDestroy, ActivityOperations {
  private readonly pool: Pool;
  private readonly recordActivity: RecordActivity;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    this.recordActivity = new RecordActivity(
      new PostgresActivityCommandGateway(
        this.pool,
        undefined,
        undefined,
        undefined,
        counterVisitPolicy,
      ),
    );
  }

  execute(command: Parameters<RecordActivity['execute']>[0]) {
    return this.recordActivity.execute(command);
  }

  readyReward(tenantId: string, membershipId: string) {
    return readReadyReward(this.pool, { tenantId, membershipId, now: new Date() });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function validatedTenant(value: string | undefined, currentRequestId: string): string {
  if (!value || !isUuid(value)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'X-Tenant-Id must be a UUID.',
      currentRequestId,
      [{ path: 'X-Tenant-Id', code: 'INVALID_UUID' }],
    );
  }
  return value;
}

function validatedIdempotencyKey(value: string | undefined, currentRequestId: string): string {
  if (!value || value.length > 120 || value.trim() !== value || /\p{Cc}/u.test(value)) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'Idempotency-Key is required and must be a bounded opaque value.',
      currentRequestId,
      [{ path: 'Idempotency-Key', code: 'INVALID_IDEMPOTENCY_KEY' }],
    );
  }
  return value;
}

function mapActivityError(error: unknown, currentRequestId: string): never {
  if (error instanceof AsyncReliabilityError) {
    const code =
      error.code === 'IDEMPOTENCY_KEY_REUSED'
        ? 'IDEMPOTENCY_KEY_REUSED'
        : 'IDEMPOTENCY_NOT_REPLAYABLE';
    throw problem(409, code, 'Idempotency conflict', error.message, currentRequestId);
  }
  if (error instanceof ActivityError) {
    const status = error.code === 'ACTIVITY_INVALID' ? 422 : 409;
    throw problem(status, error.code, 'Activity rejected', error.message, currentRequestId);
  }
  if (error instanceof LoyaltyLedgerError) {
    throw problem(
      409,
      'ACTIVITY_INVALID',
      'Activity rejected',
      'The Activity could not be posted to its loyalty account.',
      currentRequestId,
    );
  }
  throw error;
}

@Controller('business/activities')
export class ActivitiesController {
  constructor(
    @Inject(ActivityDependencies) private readonly activities: ActivityOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  async create(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') idempotencyHeader: string | undefined,
    @Headers('x-request-id') requestIdHeader: string | undefined,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
  ): Promise<ActivityResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validatedTenant(tenantHeader, currentRequestId);
    const idempotencyKey = validatedIdempotencyKey(idempotencyHeader, currentRequestId);
    let payload;
    try {
      payload = parseRecordActivityRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The Activity payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'loyalty.earn', {
        storeId: payload.storeId,
        sensitive: true,
      });
      const result = await this.activities.execute({
        tenantId,
        idempotencyKey,
        requestId: currentRequestId,
        actorRef: staff.actorRef,
        membershipId: payload.membershipId,
        storeId: payload.storeId,
        source: payload.source,
        kind: payload.kind,
        sourceRef: payload.sourceRef,
        occurredAt: new Date(payload.occurredAt),
        observedMinor:
          payload.source === 'POS' && payload.kind === 'PURCHASE'
            ? BigInt(payload.observedMinor)
            : null,
        currency: payload.source === 'POS' && payload.kind === 'PURCHASE' ? payload.currency : null,
      });
      // Le passage est déjà enregistré : une panne de cette lecture ne doit jamais le faire échouer.
      const reward = await this.activities
        .readyReward?.(tenantId, payload.membershipId)
        .catch(() => null);
      return {
        ...result.result,
        ...(reward
          ? { rewardReady: { name: reward.name, costUnits: reward.costUnits.toString() } }
          : {}),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapActivityError(error, currentRequestId);
    }
  }
}
