import {
  MerchantSignupError,
  StaffAccessError,
  type MerchantSignupRepository,
  type MerchantSignupTransaction,
  type StaffUser,
} from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { SignUpMerchant } from './merchant-signup';

const now = new Date('2026-12-15T12:00:00.000Z');

function setup(existing?: Partial<StaffUser>) {
  const calls: string[] = [];
  const recorded: Record<string, unknown> = {};
  const transaction: MerchantSignupTransaction = {
    ensureStaffUser: (candidate) => {
      calls.push('user');
      return Promise.resolve({ ...candidate, ...existing });
    },
    insertTenant: (tenant) => {
      calls.push('tenant');
      recorded.tenant = tenant;
      return Promise.resolve();
    },
    insertStaffMembership: (membership) => {
      calls.push('membership');
      recorded.membership = membership;
      return Promise.resolve();
    },
    insertBusinessProfile: (profile) => {
      calls.push('profile');
      recorded.profile = profile;
      return Promise.resolve();
    },
    appendAuditEvent: (event) => {
      calls.push('audit');
      recorded.audit = event;
      return Promise.resolve();
    },
  };
  const repository: MerchantSignupRepository = {
    listPending: () => Promise.resolve([]),
    transaction: (_tenantId, operation) => operation(transaction),
  };
  let id = 0;
  const useCase = new SignUpMerchant({
    repository,
    newId: () => `00000000-0000-4000-8000-00000000000${++id}`,
    now: () => now,
    slugSuffix: () => 'k3x9p2',
  });
  return { useCase, calls, recorded };
}

const command = {
  identity: { provider: 'workos', subject: 'user_01', displayName: 'Youssef' },
  businessName: 'Café Atlas',
  activity: 'CAFE',
  city: 'Casablanca',
  district: 'Maârif',
  whatsappPhone: '06 12 34 56 78',
};

describe('SignUpMerchant (FID-81)', () => {
  it('creates tenant, owner and profile in one transaction', async () => {
    const { useCase, calls, recorded } = setup();
    const result = await useCase.execute(command, 'req-1');
    expect(calls).toEqual(['user', 'tenant', 'membership', 'profile', 'audit']);
    expect(result.tenant).toMatchObject({
      name: 'Café Atlas',
      slug: 'cafe-atlas-k3x9p2',
      locale: 'fr-MA',
      brandConfiguration: { primaryColor: '#00838F' },
    });
    expect(recorded.membership).toMatchObject({ role: 'OWNER', allStores: true });
    expect(result.profile).toMatchObject({
      tenantId: result.tenant.id,
      activity: 'CAFE',
      city: 'Casablanca',
      district: 'Maârif',
      whatsappPhone: '+212612345678',
    });
    expect(recorded.audit).toMatchObject({
      action: 'tenant.created',
      details: { source: 'merchant-signup', activity: 'CAFE' },
    });
  });

  it('rejects invalid input before opening a transaction', async () => {
    const { useCase, calls } = setup();
    await expect(useCase.execute({ ...command, whatsappPhone: '123' }, 'req-1')).rejects.toThrow(
      MerchantSignupError,
    );
    expect(calls).toEqual([]);
  });

  it('refuses store terminals and revoked identities', async () => {
    const terminal = setup();
    await expect(
      terminal.useCase.execute(
        { ...command, identity: { ...command.identity, provider: 'fideleo-terminal' } },
        'req-1',
      ),
    ).rejects.toThrow(StaffAccessError);
    const revoked = setup({ status: 'REVOKED' });
    await expect(revoked.useCase.execute(command, 'req-1')).rejects.toThrow(StaffAccessError);
    expect(revoked.calls).toEqual(['user']);
  });
});
