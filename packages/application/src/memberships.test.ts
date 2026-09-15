import type {
  BusinessMembershipProfile,
  Customer,
  Membership,
  MembershipPage,
  MembershipRepository,
} from '@fideleo/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  ActivateBusinessMembership,
  CloseMyMembership,
  JoinMembership,
  SuspendBusinessMembership,
} from './memberships';

const now = new Date('2026-09-15T10:00:00.000Z');
const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'provider-subject',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: now,
  status: 'ACTIVE',
  createdAt: now,
  updatedAt: now,
  closedAt: null,
};
const membership: Membership = {
  id: '6f80b492-298b-4b27-9179-47ed41389b30',
  tenantId: '3623af8c-703c-4ab7-a769-81e7e4d92140',
  customerId: customer.id,
  status: 'ACTIVE',
  createdAt: now,
  updatedAt: now,
  suspendedAt: null,
  closedAt: null,
  reactivatedAt: null,
};

function repository(overrides: Partial<MembershipRepository> = {}): MembershipRepository {
  return {
    join: vi.fn().mockResolvedValue(membership),
    listForCustomer: vi
      .fn()
      .mockResolvedValue({ items: [], nextCursor: null } satisfies MembershipPage),
    closeForCustomer: vi.fn().mockResolvedValue({ ...membership, status: 'CLOSED', closedAt: now }),
    findForTenant: vi.fn().mockResolvedValue({
      membership,
      verifiedEmail: customer.verifiedEmail,
    } satisfies BusinessMembershipProfile),
    suspendForTenant: vi
      .fn()
      .mockResolvedValue({ ...membership, status: 'SUSPENDED', suspendedAt: now }),
    activateForTenant: vi.fn().mockResolvedValue(membership),
    ...overrides,
  };
}

const dependencies = (value: MembershipRepository) => ({
  repository: value,
  newId: () => membership.id,
  now: () => now,
});

describe('Membership application boundary', () => {
  it('joins only from an already resolved authenticated Customer, never QR or body identity', async () => {
    const port = repository();
    await expect(
      new JoinMembership(dependencies(port)).execute(membership.tenantId, customer),
    ).resolves.toEqual(membership);
    expect(port.join).toHaveBeenCalledWith({
      id: membership.id,
      tenantId: membership.tenantId,
      customerId: customer.id,
      now,
    });
    expect(JSON.stringify((port.join as ReturnType<typeof vi.fn>).mock.calls)).not.toContain('qr');
  });

  it('rejects join or reactivation for a closed global Customer', async () => {
    const port = repository();
    await expect(
      new JoinMembership(dependencies(port)).execute(membership.tenantId, {
        ...customer,
        status: 'CLOSED',
        closedAt: now,
      }),
    ).rejects.toMatchObject({ code: 'MEMBERSHIP_JOIN_UNAVAILABLE' });
    expect(port.join).not.toHaveBeenCalled();
  });

  it('closes only through the Customer-scoped port', async () => {
    const port = repository();
    await new CloseMyMembership(dependencies(port)).execute(customer, membership.id);
    expect(port.closeForCustomer).toHaveBeenCalledWith(customer.id, membership.id, now);
  });

  it('keeps suspension idempotent and never lets Business reopen CLOSED', async () => {
    const suspendedPort = repository({
      suspendForTenant: vi
        .fn()
        .mockResolvedValue({ ...membership, status: 'SUSPENDED', suspendedAt: now }),
    });
    await expect(
      new SuspendBusinessMembership(dependencies(suspendedPort)).execute(
        membership.tenantId,
        membership.id,
      ),
    ).resolves.toMatchObject({ status: 'SUSPENDED' });

    const closedPort = repository({
      activateForTenant: vi
        .fn()
        .mockResolvedValue({ ...membership, status: 'CLOSED', closedAt: now }),
    });
    await expect(
      new ActivateBusinessMembership(dependencies(closedPort)).execute(
        membership.tenantId,
        membership.id,
      ),
    ).rejects.toMatchObject({ code: 'MEMBERSHIP_CLOSED' });
  });
});
