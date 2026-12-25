import { RecordLoyaltyAdjustment, type LoyaltyAdjustmentResult } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import { parseLoyaltyAdjustmentRequest, type LoyaltyAdjustmentResponse } from '@fideleo/contracts';
import { AsyncReliabilityError, PostgresLoyaltyAdjustmentCommandGateway } from '@fideleo/database';
import { LoyaltyAdjustmentError, LoyaltyLedgerError, StaffAccessError } from '@fideleo/domain';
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

export interface LoyaltyAdjustmentOperations {
  execute(command: Parameters<RecordLoyaltyAdjustment['execute']>[0]): Promise<{
    replayed: boolean;
    result: LoyaltyAdjustmentResult;
  }>;
  findActivityStore(tenantId: string, activityId: string): Promise<string | null>;
}

@Injectable()
export class LoyaltyAdjustmentDependencies implements OnModuleDestroy, LoyaltyAdjustmentOperations {
  private readonly pool: Pool;
  private readonly adjustment: RecordLoyaltyAdjustment;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    this.adjustment = new RecordLoyaltyAdjustment(
      new PostgresLoyaltyAdjustmentCommandGateway(this.pool),
    );
  }

  execute(command: Parameters<RecordLoyaltyAdjustment['execute']>[0]) {
    return this.adjustment.execute(command);
  }

  findActivityStore(tenantId: string, activityId: string) {
    return this.adjustment.findActivityStore(tenantId, activityId);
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

function mapAdjustmentError(error: unknown, currentRequestId: string): never {
  if (error instanceof AsyncReliabilityError) {
    const code =
      error.code === 'IDEMPOTENCY_KEY_REUSED'
        ? 'IDEMPOTENCY_KEY_REUSED'
        : 'IDEMPOTENCY_NOT_REPLAYABLE';
    throw problem(409, code, 'Idempotency conflict', error.message, currentRequestId);
  }
  if (error instanceof LoyaltyAdjustmentError) {
    const status =
      error.code === 'ADJUSTMENT_INVALID'
        ? 422
        : error.code === 'ADJUSTMENT_ACTIVITY_NOT_FOUND'
          ? 404
          : 409;
    throw problem(
      status,
      error.code,
      'Loyalty adjustment rejected',
      error.message,
      currentRequestId,
    );
  }
  if (error instanceof LoyaltyLedgerError) {
    if (error.code === 'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT') {
      throw problem(
        409,
        'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT',
        'Loyalty adjustment rejected',
        'An active loyalty hold must be released or expire before this adjustment.',
        currentRequestId,
      );
    }
    throw problem(
      409,
      'ADJUSTMENT_INVALID',
      'Loyalty adjustment rejected',
      'The adjustment could not be posted to its loyalty account.',
      currentRequestId,
    );
  }
  throw error;
}

@Controller('business/loyalty-adjustments')
export class LoyaltyAdjustmentsController {
  constructor(
    @Inject(LoyaltyAdjustmentDependencies)
    private readonly adjustments: LoyaltyAdjustmentOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  async create(
    @Headers('x-tenant-id') tenantHeader: string | undefined,
    @Headers('idempotency-key') idempotencyHeader: string | undefined,
    @Headers('x-request-id') requestIdHeader: string | undefined,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
  ): Promise<LoyaltyAdjustmentResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = validatedTenant(tenantHeader, currentRequestId);
    const idempotencyKey = validatedIdempotencyKey(idempotencyHeader, currentRequestId);
    let payload;
    try {
      payload = parseLoyaltyAdjustmentRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The loyalty adjustment payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }

    try {
      const staff = await this.authorization.authorizeTenantPermission(
        identity,
        tenantId,
        'loyalty.adjust',
        { sensitive: true },
      );
      const storeId = await this.adjustments.findActivityStore(tenantId, payload.activityId);
      if (!storeId) {
        throw new LoyaltyAdjustmentError(
          'ADJUSTMENT_ACTIVITY_NOT_FOUND',
          'Accepted Activity was not found.',
        );
      }
      this.authorization.assertStoreScope(staff, 'loyalty.adjust', storeId);
      const result = await this.adjustments.execute({
        tenantId,
        idempotencyKey,
        requestId: currentRequestId,
        actorRef: staff.actorRef,
        activityId: payload.activityId,
        kind: payload.kind,
        sourceRef: payload.sourceRef,
        quantity: BigInt(payload.quantity),
        reason: payload.reason,
      });
      return result.result;
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapAdjustmentError(error, currentRequestId);
    }
  }
}
