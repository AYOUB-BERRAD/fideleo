import { randomUUID } from 'node:crypto';
import { CreateStore, GetStore, UpdateStore, type StoreResult } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCreateStoreRequest,
  parseUpdateStoreRequest,
  type StoreResponse,
} from '@fideleo/contracts';
import { PostgresStoreRepository } from '@fideleo/database';
import { StaffAccessError, StoreError, TenantError } from '@fideleo/domain';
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
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

function toResponse(result: StoreResult): StoreResponse {
  const { store } = result;
  return {
    id: store.id,
    tenantId: store.tenantId,
    name: store.name,
    code: store.code,
    timezone: store.timezone,
    status: store.status,
    hours: store.hours,
    brandOverride: store.brandOverride,
    brandConfiguration: result.brandConfiguration,
    brandSource: result.brandSource,
    googleReviewUrl: store.googleReviewUrl,
    version: store.version.toString(),
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
    suspendedAt: store.suspendedAt?.toISOString() ?? null,
  };
}

function validateIdentifiers(
  tenantId: string,
  storeId: string | null,
  currentRequestId: string,
): void {
  const errors = [
    ...(!isUuid(tenantId) ? [{ path: 'tenantId', code: 'INVALID_UUID' }] : []),
    ...(storeId !== null && !isUuid(storeId) ? [{ path: 'storeId', code: 'INVALID_UUID' }] : []),
  ];
  if (errors.length > 0) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'A store scope identifier is invalid.',
      currentRequestId,
      errors,
    );
  }
}

function parseVersion(header: string | undefined, currentRequestId: string): bigint {
  if (header === undefined) {
    throw problem(
      428,
      'STORE_VERSION_REQUIRED',
      'Store version required',
      'If-Match must contain the current quoted store version.',
      currentRequestId,
    );
  }
  const match = /^"([1-9]\d*)"$/u.exec(header);
  if (!match?.[1]) {
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'If-Match must contain a positive quoted decimal version.',
      currentRequestId,
      [{ path: 'If-Match', code: 'INVALID_VERSION' }],
    );
  }
  return BigInt(match[1]);
}

function mapStoreError(error: unknown, currentRequestId: string): never {
  if (error instanceof TenantError) {
    const status = error.code === 'TENANT_NOT_OPERATIONAL' ? 409 : 422;
    throw problem(status, error.code, 'Tenant operation rejected', error.message, currentRequestId);
  }
  if (!(error instanceof StoreError)) throw error;
  if (error.code === 'ONBOARDING_PUBLICATION_IN_PROGRESS') {
    throw problem(
      409,
      error.code,
      'Onboarding publication in progress',
      error.message,
      currentRequestId,
    );
  }
  if (error.code === 'STORE_NOT_FOUND' || error.code === 'STORE_TENANT_MISMATCH') {
    throw problem(
      404,
      'STORE_NOT_FOUND',
      'Store not found',
      'Tenant or store was not found.',
      currentRequestId,
    );
  }
  if (error.code === 'STORE_CODE_CONFLICT') {
    throw problem(409, error.code, 'Store code conflict', error.message, currentRequestId);
  }
  if (error.code === 'STORE_VERSION_CONFLICT') {
    throw problem(412, error.code, 'Store version conflict', error.message, currentRequestId);
  }
  if (error.code === 'STORE_NOT_OPERATIONAL') {
    throw problem(409, error.code, 'Store operation rejected', error.message, currentRequestId);
  }
  throw problem(422, error.code, 'Store operation rejected', error.message, currentRequestId);
}

@Injectable()
export class StoreDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly createStore: CreateStore;
  readonly getStore: GetStore;
  readonly updateStore: UpdateStore;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    const dependencies = {
      repository: new PostgresStoreRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.createStore = new CreateStore(dependencies);
    this.getStore = new GetStore(dependencies);
    this.updateStore = new UpdateStore(dependencies);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('tenants/:tenantId/stores')
export class StoresController {
  constructor(
    @Inject(StoreDependencies) private readonly dependencies: StoreDependencies,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  async create(
    @Param('tenantId') tenantId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StoreResponse> {
    const currentRequestId = requestId(requestIdHeader);
    validateIdentifiers(tenantId, null, currentRequestId);
    let payload;
    try {
      payload = parseCreateStoreRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The store payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'stores.manage', {
        sensitive: true,
      });
      const result = await this.dependencies.createStore.execute(
        { tenantId, ...payload },
        { requestId: currentRequestId, actorRef: staff.actorRef },
      );
      reply.header('ETag', `"${result.store.version}"`);
      return toResponse(result);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapStoreError(error, currentRequestId);
    }
  }

  @Get(':storeId')
  async get(
    @Param('tenantId') tenantId: string,
    @Param('storeId') storeId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StoreResponse> {
    const currentRequestId = requestId(requestIdHeader);
    validateIdentifiers(tenantId, storeId, currentRequestId);
    try {
      await this.authorization.authorize(identity, tenantId, 'stores.read', { storeId });
      const result = await this.dependencies.getStore.execute(tenantId, storeId);
      reply.header('ETag', `"${result.store.version}"`);
      return toResponse(result);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapStoreError(error, currentRequestId);
    }
  }

  @Patch(':storeId')
  @HttpCode(200)
  async update(
    @Param('tenantId') tenantId: string,
    @Param('storeId') storeId: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StoreResponse> {
    const currentRequestId = requestId(requestIdHeader);
    validateIdentifiers(tenantId, storeId, currentRequestId);
    const expectedVersion = parseVersion(ifMatch, currentRequestId);
    let payload;
    try {
      payload = parseUpdateStoreRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The store update payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorize(identity, tenantId, 'stores.manage', {
        storeId,
        sensitive: true,
      });
      const result = await this.dependencies.updateStore.execute(
        { tenantId, storeId, expectedVersion, ...payload },
        { requestId: currentRequestId, actorRef: staff.actorRef },
      );
      reply.header('ETag', `"${result.store.version}"`);
      return toResponse(result);
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError) {
        return mapAccessError(error, currentRequestId);
      }
      return mapStoreError(error, currentRequestId);
    }
  }
}
