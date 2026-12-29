import type { AuditEvent, Tenant } from './tenant';

export const staffRoles = ['OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST'] as const;
export type StaffRole = (typeof staffRoles)[number];

export const staffUserStatuses = ['ACTIVE', 'REVOKED'] as const;
export type StaffUserStatus = (typeof staffUserStatuses)[number];

export const staffMembershipStatuses = ['ACTIVE', 'SUSPENDED', 'REVOKED'] as const;
export type StaffMembershipStatus = (typeof staffMembershipStatuses)[number];

export const staffPermissions = [
  'tenant.manage',
  'stores.read',
  'stores.manage',
  'loyalty.earn',
  'loyalty.adjust',
  'rewards.manage',
  'rewards.fulfill',
  'programs.publish',
  'campaigns.approve',
  'campaigns.send',
  'customers.read',
  'memberships.read',
  'memberships.manage',
  'customers.export',
  'staff.manage',
  'qr.resolve',
  // FID-87 : tableau de bord des résultats agrégés (aucune donnée nominative).
  'results.read',
  // FID-88 : réglages des relances Wallet automatiques du commerce.
  'reminders.manage',
] as const;
export type StaffPermission = (typeof staffPermissions)[number];

const permissionsByRole: Record<StaffRole, ReadonlySet<StaffPermission>> = {
  // FID-104 : le propriétaire corrige aussi un passage saisi par erreur (avenant ADR-006).
  OWNER: new Set(staffPermissions),
  MANAGER: new Set([
    'stores.read',
    'stores.manage',
    'loyalty.earn',
    'loyalty.adjust',
    'rewards.manage',
    'rewards.fulfill',
    'customers.read',
    'customers.export',
    'memberships.read',
    'memberships.manage',
    'qr.resolve',
    'results.read',
    'reminders.manage',
  ]),
  CASHIER: new Set([
    'stores.read',
    'loyalty.earn',
    'rewards.fulfill',
    'customers.read',
    'memberships.read',
    'qr.resolve',
  ]),
  MARKETING: new Set([
    'stores.read',
    'campaigns.approve',
    'campaigns.send',
    'customers.read',
    'reminders.manage',
  ]),
  ANALYST: new Set(['stores.read', 'results.read']),
};

export class StaffAccessError extends Error {
  constructor(
    readonly code:
      | 'STAFF_ACCESS_DENIED'
      | 'STAFF_IDENTITY_REVOKED'
      | 'STAFF_MEMBERSHIP_REVOKED'
      | 'STAFF_SCOPE_REQUIRED'
      | 'STAFF_STORE_FORBIDDEN'
      | 'STAFF_STATE_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'StaffAccessError';
  }
}

export interface StaffUser {
  id: string;
  provider: string;
  subject: string;
  displayName: string;
  status: StaffUserStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface StaffMembership {
  id: string;
  tenantId: string;
  staffUserId: string;
  role: StaffRole;
  status: StaffMembershipStatus;
  allStores: boolean;
  createdAt: Date;
  updatedAt: Date;
  revokedAt: Date | null;
}

export interface StaffAccess {
  user: StaffUser;
  membership: StaffMembership;
  storeIds: readonly string[];
}

function invalid(message: string): never {
  throw new StaffAccessError('STAFF_STATE_INVALID', message);
}

function required(value: string, field: string, maximum: number): string {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maximum) invalid(`${field} is invalid.`);
  return normalized;
}

export function createStaffUser(input: {
  id: string;
  provider: string;
  subject: string;
  displayName: string;
  now: Date;
}): StaffUser {
  if (Number.isNaN(input.now.getTime())) invalid('Staff user timestamp is invalid.');
  return {
    id: input.id,
    provider: required(input.provider, 'Staff identity provider', 80),
    subject: required(input.subject, 'Staff identity subject', 200),
    displayName: required(input.displayName, 'Staff display name', 160),
    status: 'ACTIVE',
    createdAt: new Date(input.now),
    updatedAt: new Date(input.now),
  };
}

export function reconstituteStaffUser(user: StaffUser): StaffUser {
  const base = createStaffUser({
    id: user.id,
    provider: user.provider,
    subject: user.subject,
    displayName: user.displayName,
    now: user.createdAt,
  });
  if (!staffUserStatuses.includes(user.status) || user.updatedAt < user.createdAt)
    return invalid('Stored staff user state is invalid.');
  return { ...base, status: user.status, updatedAt: new Date(user.updatedAt) };
}

export function createStaffMembership(input: {
  id: string;
  tenantId: string;
  staffUserId: string;
  role: StaffRole;
  allStores: boolean;
  now: Date;
}): StaffMembership {
  if (!staffRoles.includes(input.role) || Number.isNaN(input.now.getTime()))
    return invalid('Staff membership is invalid.');
  if (input.role === 'OWNER' && !input.allStores)
    return invalid('Owner membership must cover all stores.');
  if ((input.role === 'CASHIER' || input.role === 'ANALYST') && input.allStores)
    return invalid(`${input.role} membership requires explicit store scopes.`);
  return {
    id: input.id,
    tenantId: input.tenantId,
    staffUserId: input.staffUserId,
    role: input.role,
    status: 'ACTIVE',
    allStores: input.allStores,
    createdAt: new Date(input.now),
    updatedAt: new Date(input.now),
    revokedAt: null,
  };
}

export function reconstituteStaffMembership(membership: StaffMembership): StaffMembership {
  const base = createStaffMembership({
    id: membership.id,
    tenantId: membership.tenantId,
    staffUserId: membership.staffUserId,
    role: membership.role,
    allStores: membership.allStores,
    now: membership.createdAt,
  });
  if (
    !staffMembershipStatuses.includes(membership.status) ||
    membership.updatedAt < membership.createdAt ||
    (membership.status === 'REVOKED') !== Boolean(membership.revokedAt)
  ) {
    return invalid('Stored staff membership state is invalid.');
  }
  return {
    ...base,
    status: membership.status,
    updatedAt: new Date(membership.updatedAt),
    revokedAt: membership.revokedAt ? new Date(membership.revokedAt) : null,
  };
}

export function permissionsForRole(role: StaffRole): ReadonlySet<StaffPermission> {
  return permissionsByRole[role];
}

export function assertStaffAuthorized(
  access: StaffAccess,
  permission: StaffPermission,
  storeId?: string,
): void {
  assertStaffPermission(access, permission);
  if (permission === 'memberships.read' || permission === 'memberships.manage') return;
  if (access.membership.allStores) return;
  if (!storeId)
    throw new StaffAccessError('STAFF_SCOPE_REQUIRED', 'An explicit store scope is required.');
  if (!access.storeIds.includes(storeId))
    throw new StaffAccessError('STAFF_STORE_FORBIDDEN', 'Store is outside the staff scope.');
}

export function assertStaffPermission(access: StaffAccess, permission: StaffPermission): void {
  if (access.user.status !== 'ACTIVE')
    throw new StaffAccessError('STAFF_IDENTITY_REVOKED', 'Staff identity is revoked.');
  if (access.membership.status !== 'ACTIVE')
    throw new StaffAccessError('STAFF_MEMBERSHIP_REVOKED', 'Staff membership is not active.');
  if (!permissionsForRole(access.membership.role).has(permission))
    throw new StaffAccessError('STAFF_ACCESS_DENIED', 'Staff permission is not granted.');
}

export interface ExternalStaffIdentity {
  provider: string;
  subject: string;
  displayName: string;
}

export interface StaffAccessRepository {
  findAccess(identity: ExternalStaffIdentity, tenantId: string): Promise<StaffAccess | null>;
}

export interface StaffOperationStore {
  id: string;
  name: string;
}

export interface StaffOperationContext {
  tenantId: string;
  tenantName: string;
  staffMembershipId: string;
  role: StaffRole;
  stores: readonly StaffOperationStore[];
}

export interface StaffOperationContextRepository {
  listOperationContexts(identity: ExternalStaffIdentity): Promise<readonly StaffOperationContext[]>;
}

export interface StaffTenantOnboardingTransaction {
  ensureStaffUser(candidate: StaffUser): Promise<StaffUser>;
  insertTenant(tenant: Tenant): Promise<void>;
  insertStaffMembership(membership: StaffMembership): Promise<void>;
  appendAuditEvent(event: AuditEvent): Promise<void>;
}

export interface StaffTenantOnboardingRepository {
  transaction<T>(
    tenantId: string,
    operation: (transaction: StaffTenantOnboardingTransaction) => Promise<T>,
  ): Promise<T>;
}
