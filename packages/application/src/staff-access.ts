import {
  assertStaffAuthorized,
  assertStaffPermission,
  createStaffMembership,
  createStaffUser,
  createTenant,
  StaffAccessError,
  type AuditEvent,
  type BrandConfiguration,
  type ExternalStaffIdentity,
  type StaffAccess,
  type StaffAccessRepository,
  type StaffPermission,
  type StaffOperationContext,
  type StaffOperationContextRepository,
  type StaffTenantOnboardingRepository,
  type Tenant,
} from '@fideleo/domain';

export class ListStaffOperationContexts {
  constructor(private readonly repository: StaffOperationContextRepository) {}

  execute(identity: ExternalStaffIdentity): Promise<readonly StaffOperationContext[]> {
    return this.repository.listOperationContexts(identity);
  }
}

export interface AuthenticatedStaffContext {
  access: StaffAccess;
  actorRef: string;
}

export class AuthorizeStaffAccess {
  constructor(private readonly repository: StaffAccessRepository) {}

  async execute(
    identity: ExternalStaffIdentity,
    tenantId: string,
    permission: StaffPermission,
    storeId?: string,
  ): Promise<AuthenticatedStaffContext> {
    const access = await this.repository.findAccess(identity, tenantId);
    if (!access) {
      throw new StaffAccessError(
        'STAFF_ACCESS_DENIED',
        'No active staff membership exists for this tenant.',
      );
    }
    assertStaffAuthorized(access, permission, storeId);
    return { access, actorRef: `staff-membership:${access.membership.id}` };
  }

  async executeTenantPermission(
    identity: ExternalStaffIdentity,
    tenantId: string,
    permission: StaffPermission,
  ): Promise<AuthenticatedStaffContext> {
    const access = await this.repository.findAccess(identity, tenantId);
    if (!access) {
      throw new StaffAccessError(
        'STAFF_ACCESS_DENIED',
        'No active staff membership exists for this tenant.',
      );
    }
    assertStaffPermission(access, permission);
    return { access, actorRef: `staff-membership:${access.membership.id}` };
  }
}

export interface CreateTenantForStaffCommand {
  name: string;
  slug: string;
  locale: string;
  brandConfiguration: BrandConfiguration;
  identity: ExternalStaffIdentity;
}

export interface StaffTenantOnboardingDependencies {
  repository: StaffTenantOnboardingRepository;
  newId: () => string;
  now: () => Date;
}

export interface StaffTenantOnboardingResult {
  tenant: Tenant;
  ownerMembershipId: string;
}

export class CreateTenantForStaff {
  constructor(private readonly dependencies: StaffTenantOnboardingDependencies) {}

  execute(
    command: CreateTenantForStaffCommand,
    requestId: string,
  ): Promise<StaffTenantOnboardingResult> {
    const now = this.dependencies.now();
    const tenant = createTenant({
      id: this.dependencies.newId(),
      name: command.name,
      slug: command.slug,
      locale: command.locale,
      brandConfiguration: command.brandConfiguration,
      now,
    });
    const candidate = createStaffUser({
      id: this.dependencies.newId(),
      ...command.identity,
      now,
    });

    return this.dependencies.repository.transaction(tenant.id, async (transaction) => {
      const user = await transaction.ensureStaffUser(candidate);
      if (user.status !== 'ACTIVE') {
        throw new StaffAccessError('STAFF_IDENTITY_REVOKED', 'Staff identity is revoked.');
      }
      const membership = createStaffMembership({
        id: this.dependencies.newId(),
        tenantId: tenant.id,
        staffUserId: user.id,
        role: 'OWNER',
        allStores: true,
        now,
      });
      const event: AuditEvent = {
        id: this.dependencies.newId(),
        tenantId: tenant.id,
        actorRef: `staff-membership:${membership.id}`,
        action: 'tenant.created',
        resourceType: 'tenant',
        resourceId: tenant.id,
        outcome: 'success',
        requestId,
        occurredAt: now,
        details: { status: tenant.status },
      };

      await transaction.insertTenant(tenant);
      await transaction.insertStaffMembership(membership);
      await transaction.appendAuditEvent(event);
      return { tenant, ownerMembershipId: membership.id };
    });
  }
}
