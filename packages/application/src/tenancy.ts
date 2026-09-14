import {
  createTenant,
  suspendTenant,
  TenantError,
  type AuditEvent,
  type BrandConfiguration,
  type Tenant,
  type TenantRepository,
} from '@fideleo/domain';

export interface OperationContext {
  requestId: string;
  actorRef: string;
}

export interface CreateTenantCommand {
  name: string;
  slug: string;
  locale: string;
  brandConfiguration: BrandConfiguration;
}

export interface TenantUseCaseDependencies {
  repository: TenantRepository;
  newId: () => string;
  now: () => Date;
}

function auditEvent(
  dependencies: TenantUseCaseDependencies,
  tenant: Tenant,
  context: OperationContext,
  action: AuditEvent['action'],
  details: AuditEvent['details'],
): AuditEvent {
  return {
    id: dependencies.newId(),
    tenantId: tenant.id,
    actorRef: context.actorRef,
    action,
    resourceType: 'tenant',
    resourceId: tenant.id,
    outcome: 'success',
    requestId: context.requestId,
    occurredAt: dependencies.now(),
    details,
  };
}

export class CreateTenant {
  constructor(private readonly dependencies: TenantUseCaseDependencies) {}

  async execute(command: CreateTenantCommand, context: OperationContext): Promise<Tenant> {
    const tenant = createTenant({
      ...command,
      id: this.dependencies.newId(),
      now: this.dependencies.now(),
    });
    const event = auditEvent(this.dependencies, tenant, context, 'tenant.created', {
      status: tenant.status,
    });

    return this.dependencies.repository.transaction(tenant.id, async (transaction) => {
      await transaction.insertTenant(tenant);
      await transaction.appendAuditEvent(event);
      return tenant;
    });
  }
}

export class SuspendTenant {
  constructor(private readonly dependencies: TenantUseCaseDependencies) {}

  async execute(tenantId: string, context: OperationContext): Promise<Tenant> {
    return this.dependencies.repository.transaction(tenantId, async (transaction) => {
      const current = await transaction.findTenantById(tenantId, true);
      if (!current) throw new TenantError('TENANT_NOT_FOUND', 'Tenant was not found.');
      if (current.status === 'SUSPENDED') return current;

      const suspended = suspendTenant(current, this.dependencies.now());
      await transaction.updateTenant(suspended);
      await transaction.appendAuditEvent(
        auditEvent(this.dependencies, suspended, context, 'tenant.suspended', {
          previousStatus: current.status,
          status: suspended.status,
        }),
      );
      return suspended;
    });
  }
}
