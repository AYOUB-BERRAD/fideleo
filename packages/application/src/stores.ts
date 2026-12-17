import {
  assertTenantOperational,
  createStore,
  resolveStoreBrand,
  StoreError,
  updateStore,
  type AuditEvent,
  type BrandConfiguration,
  type Store,
  type StoreRepository,
  type StoreStatus,
  type Tenant,
  type WeeklyHours,
} from '@fideleo/domain';
import type { OperationContext } from './tenancy';

export interface CreateStoreCommand {
  id?: string;
  tenantId: string;
  name: string;
  code: string;
  timezone: string;
  hours: WeeklyHours;
  brandConfiguration: BrandConfiguration | null;
}

export interface UpdateStoreCommand {
  tenantId: string;
  storeId: string;
  expectedVersion: bigint;
  name?: string;
  timezone?: string;
  hours?: WeeklyHours;
  brandConfiguration?: BrandConfiguration | null;
  googleReviewUrl?: string | null;
  status?: StoreStatus;
}

export interface StoreResult {
  store: Store;
  brandConfiguration: BrandConfiguration;
  brandSource: 'STORE' | 'TENANT';
}

export interface StoreUseCaseDependencies {
  repository: StoreRepository;
  newId: () => string;
  now: () => Date;
}

function result(store: Store, tenant: Tenant): StoreResult {
  const brand = resolveStoreBrand(store, tenant);
  return { store, brandConfiguration: brand.configuration, brandSource: brand.source };
}

function storeAudit(
  dependencies: StoreUseCaseDependencies,
  store: Store,
  context: OperationContext,
  action: 'store.created' | 'store.updated',
  details: Record<string, unknown>,
): AuditEvent {
  return {
    id: dependencies.newId(),
    tenantId: store.tenantId,
    actorRef: context.actorRef,
    action,
    resourceType: 'store',
    resourceId: store.id,
    outcome: 'success',
    requestId: context.requestId,
    occurredAt: dependencies.now(),
    details,
  };
}

export class CreateStore {
  constructor(private readonly dependencies: StoreUseCaseDependencies) {}

  execute(command: CreateStoreCommand, context: OperationContext): Promise<StoreResult> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const tenant = await transaction.findTenantById(command.tenantId, true);
      if (!tenant) throw new StoreError('STORE_NOT_FOUND', 'Tenant or store was not found.');
      assertTenantOperational(tenant);
      const store = createStore({
        ...command,
        id: command.id ?? this.dependencies.newId(),
        brandOverride: command.brandConfiguration,
        now: this.dependencies.now(),
      });
      await transaction.insertStore(store);
      await transaction.appendAuditEvent(
        storeAudit(this.dependencies, store, context, 'store.created', {
          code: store.code,
          status: store.status,
        }),
      );
      return result(store, tenant);
    });
  }
}

export class GetStore {
  constructor(private readonly dependencies: StoreUseCaseDependencies) {}

  execute(tenantId: string, storeId: string): Promise<StoreResult> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const [tenant, store] = await Promise.all([
        transaction.findTenantById(tenantId),
        transaction.findStoreById(tenantId, storeId),
      ]);
      if (!tenant || !store)
        throw new StoreError('STORE_NOT_FOUND', 'Tenant or store was not found.');
      return result(store, tenant);
    });
  }
}

export class UpdateStore {
  constructor(private readonly dependencies: StoreUseCaseDependencies) {}

  execute(command: UpdateStoreCommand, context: OperationContext): Promise<StoreResult> {
    return this.dependencies.repository.transaction(command.tenantId, async (transaction) => {
      const tenant = await transaction.findTenantById(command.tenantId, true);
      if (!tenant) throw new StoreError('STORE_NOT_FOUND', 'Tenant or store was not found.');
      assertTenantOperational(tenant);
      const current = await transaction.findStoreById(command.tenantId, command.storeId, true);
      if (!current) throw new StoreError('STORE_NOT_FOUND', 'Tenant or store was not found.');
      if (current.version !== command.expectedVersion) {
        throw new StoreError('STORE_VERSION_CONFLICT', 'Store version does not match If-Match.');
      }
      const changedFields = [
        'name',
        'timezone',
        'hours',
        'brandConfiguration',
        'googleReviewUrl',
        'status',
      ].filter((field) => command[field as keyof UpdateStoreCommand] !== undefined);
      const updated = updateStore(
        current,
        {
          name: command.name,
          timezone: command.timezone,
          hours: command.hours,
          brandOverride: command.brandConfiguration,
          googleReviewUrl: command.googleReviewUrl,
          status: command.status,
        },
        this.dependencies.now(),
      );
      await transaction.updateStore(updated, current.version);
      await transaction.appendAuditEvent(
        storeAudit(this.dependencies, updated, context, 'store.updated', {
          changedFields,
          previousStatus: current.status,
          status: updated.status,
        }),
      );
      return result(updated, tenant);
    });
  }
}
