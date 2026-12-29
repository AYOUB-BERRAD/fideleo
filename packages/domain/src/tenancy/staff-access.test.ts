import { describe, expect, it } from 'vitest';
import {
  assertStaffAuthorized,
  createStaffMembership,
  createStaffUser,
  permissionsForRole,
  StaffAccessError,
  type StaffAccess,
  type StaffRole,
} from './staff-access';

const now = new Date('2026-09-14T09:00:00Z');

function access(role: StaffRole, allStores: boolean, storeIds: string[] = []): StaffAccess {
  const user = createStaffUser({
    id: 'staff-user',
    provider: 'identity-provider',
    subject: 'provider-subject',
    displayName: 'Staff member',
    now,
  });
  const membership = createStaffMembership({
    id: 'membership',
    tenantId: 'tenant',
    staffUserId: user.id,
    role,
    allStores,
    now,
  });
  return { user, membership, storeIds };
}

describe('staff authorization policy', () => {
  it('keeps results away from cashiers and marketing, and store-scoped for managers (FID-87)', () => {
    expect(permissionsForRole('CASHIER').has('results.read')).toBe(false);
    expect(permissionsForRole('MARKETING').has('results.read')).toBe(false);
    expect(() =>
      assertStaffAuthorized(access('MANAGER', false, ['store-a']), 'results.read'),
    ).toThrow(StaffAccessError);
    expect(() =>
      assertStaffAuthorized(access('MANAGER', false, ['store-a']), 'results.read', 'store-b'),
    ).toThrow(StaffAccessError);
    expect(() => assertStaffAuthorized(access('OWNER', true, []), 'results.read')).not.toThrow();
  });

  it('keeps Wallet reminders tenant-wide and away from cashiers and analysts (FID-88)', () => {
    expect(permissionsForRole('CASHIER').has('reminders.manage')).toBe(false);
    expect(permissionsForRole('ANALYST').has('reminders.manage')).toBe(false);
    expect(() =>
      assertStaffAuthorized(access('MANAGER', false, ['store-a']), 'reminders.manage'),
    ).toThrow(StaffAccessError);
    expect(() =>
      assertStaffAuthorized(access('MARKETING', true, []), 'reminders.manage'),
    ).not.toThrow();
  });

  it.each([
    ['OWNER', true, 'stores.manage'],
    ['MANAGER', false, 'loyalty.adjust'],
    ['CASHIER', false, 'loyalty.earn'],
    ['MARKETING', false, 'campaigns.send'],
    ['ANALYST', false, 'stores.read'],
    // FID-87 : résultats agrégés pour le propriétaire, les managers et les analystes.
    ['OWNER', true, 'results.read'],
    ['MANAGER', false, 'results.read'],
    ['ANALYST', false, 'results.read'],
    // FID-88 : relances Wallet du commerce.
    ['OWNER', true, 'reminders.manage'],
    ['MANAGER', false, 'reminders.manage'],
    ['MARKETING', false, 'reminders.manage'],
  ] as const)('applies the %s role permissions', (role, allStores, permission) => {
    expect(permissionsForRole(role).has(permission)).toBe(true);
    expect(() =>
      assertStaffAuthorized(access(role, allStores, ['store-a']), permission, 'store-a'),
    ).not.toThrow();
  });

  it('requires assigned store scopes when membership is not tenant-wide', () => {
    const manager = access('MANAGER', false, ['store-a']);
    expect(() => assertStaffAuthorized(manager, 'stores.manage', 'store-a')).not.toThrow();
    expect(() => assertStaffAuthorized(manager, 'stores.manage', 'store-b')).toThrowError(
      expect.objectContaining({ code: 'STAFF_STORE_FORBIDDEN' }),
    );
    expect(() => assertStaffAuthorized(manager, 'stores.manage')).toThrowError(
      expect.objectContaining({ code: 'STAFF_SCOPE_REQUIRED' }),
    );
  });

  it('forbids cashier balance adjustments and nominative exports', () => {
    const cashier = access('CASHIER', false, ['store-a']);
    for (const permission of ['loyalty.adjust', 'customers.export'] as const) {
      expect(() => assertStaffAuthorized(cashier, permission, 'store-a')).toThrowError(
        expect.objectContaining({ code: 'STAFF_ACCESS_DENIED' }),
      );
    }
  });

  it('grants loyalty.adjust only to Owner and Manager', () => {
    expect(() =>
      assertStaffAuthorized(access('MANAGER', false, ['store-a']), 'loyalty.adjust', 'store-a'),
    ).not.toThrow();
    expect(() =>
      assertStaffAuthorized(access('OWNER', true, []), 'loyalty.adjust', 'store-a'),
    ).not.toThrow();
    for (const role of ['CASHIER', 'MARKETING', 'ANALYST'] as const) {
      const allStores = role === 'MARKETING';
      expect(() =>
        assertStaffAuthorized(access(role, allStores, ['store-a']), 'loyalty.adjust', 'store-a'),
      ).toThrowError(expect.objectContaining({ code: 'STAFF_ACCESS_DENIED' }));
    }
  });

  it('forbids analyst nominative exports by default', () => {
    expect(() =>
      assertStaffAuthorized(access('ANALYST', false, ['store-a']), 'customers.export', 'store-a'),
    ).toThrowError(expect.objectContaining({ code: 'STAFF_ACCESS_DENIED' }));
  });

  it('grants qr.resolve only to operational store roles and preserves store scopes', () => {
    expect(() =>
      assertStaffAuthorized(access('OWNER', true), 'qr.resolve', 'store-a'),
    ).not.toThrow();
    expect(() =>
      assertStaffAuthorized(access('MANAGER', false, ['store-a']), 'qr.resolve', 'store-a'),
    ).not.toThrow();
    expect(() =>
      assertStaffAuthorized(access('CASHIER', false, ['store-a']), 'qr.resolve', 'store-a'),
    ).not.toThrow();
    expect(() =>
      assertStaffAuthorized(access('CASHIER', false, ['store-a']), 'qr.resolve', 'store-b'),
    ).toThrowError(expect.objectContaining({ code: 'STAFF_STORE_FORBIDDEN' }));
    for (const role of ['MARKETING', 'ANALYST'] as const) {
      expect(() =>
        assertStaffAuthorized(access(role, false, ['store-a']), 'qr.resolve', 'store-a'),
      ).toThrowError(expect.objectContaining({ code: 'STAFF_ACCESS_DENIED' }));
    }
  });

  it('limits Membership profiles and lifecycle administration by role', () => {
    expect(() =>
      assertStaffAuthorized(access('MANAGER', false), 'memberships.manage'),
    ).not.toThrow();
    expect(() => assertStaffAuthorized(access('CASHIER', false), 'memberships.read')).not.toThrow();
    for (const role of ['CASHIER', 'MARKETING', 'ANALYST'] as const) {
      expect(() => assertStaffAuthorized(access(role, false), 'memberships.manage')).toThrowError(
        expect.objectContaining({ code: 'STAFF_ACCESS_DENIED' }),
      );
    }
    for (const role of ['MARKETING', 'ANALYST'] as const) {
      expect(() => assertStaffAuthorized(access(role, false), 'memberships.read')).toThrowError(
        expect.objectContaining({ code: 'STAFF_ACCESS_DENIED' }),
      );
    }
  });

  it('rejects revoked identities and memberships before permissions', () => {
    const revokedIdentity = access('OWNER', true);
    revokedIdentity.user.status = 'REVOKED';
    expect(() => assertStaffAuthorized(revokedIdentity, 'tenant.manage')).toThrowError(
      expect.objectContaining({ code: 'STAFF_IDENTITY_REVOKED' }),
    );

    const revokedMembership = access('OWNER', true);
    revokedMembership.membership.status = 'REVOKED';
    revokedMembership.membership.revokedAt = now;
    expect(() => assertStaffAuthorized(revokedMembership, 'tenant.manage')).toThrowError(
      expect.objectContaining({ code: 'STAFF_MEMBERSHIP_REVOKED' }),
    );
  });

  it('enforces tenant-wide owner and explicit cashier/analyst scopes', () => {
    expect(() =>
      createStaffMembership({
        id: 'owner',
        tenantId: 'tenant',
        staffUserId: 'user',
        role: 'OWNER',
        allStores: false,
        now,
      }),
    ).toThrowError(expect.objectContaining({ code: 'STAFF_STATE_INVALID' }));
    for (const role of ['CASHIER', 'ANALYST'] as const) {
      expect(() =>
        createStaffMembership({
          id: role,
          tenantId: 'tenant',
          staffUserId: 'user',
          role,
          allStores: true,
          now,
        }),
      ).toThrowError(expect.objectContaining({ code: 'STAFF_STATE_INVALID' }));
    }
  });
});
