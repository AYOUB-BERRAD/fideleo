import type { components } from '@fideleo/api-client';
import { describe, expect, it, vi } from 'vitest';
import type { CustomerApi } from './api';
import type { CustomerSessionStorage, StoredCustomerSession } from './session-storage';
import { CustomerSessionManager } from './session-manager';

const customer: components['schemas']['Customer'] = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: '2026-09-14T11:00:00.000Z',
  status: 'ACTIVE',
  createdAt: '2026-09-14T11:00:00.000Z',
  updatedAt: '2026-09-14T11:00:00.000Z',
};

class MemoryStorage implements CustomerSessionStorage {
  value: StoredCustomerSession | null = null;
  async load() {
    return this.value;
  }
  async save(session: StoredCustomerSession) {
    this.value = session;
  }
  async clear() {
    this.value = null;
  }
}

function fixture(expiresAt = '2026-09-14T13:00:00.000Z') {
  const session = { accessToken: 'access-value', refreshToken: 'refresh-value', expiresAt };
  const api: CustomerApi = {
    exchange: vi.fn().mockResolvedValue({ customer, session }),
    refresh: vi.fn().mockResolvedValue({
      customer,
      session: {
        ...session,
        accessToken: 'refreshed-value',
        expiresAt: '2026-09-14T14:00:00.000Z',
      },
    }),
    current: vi.fn().mockResolvedValue({ customer, authenticatedAt: null }),
    revoke: vi.fn().mockResolvedValue(undefined),
    recover: vi.fn().mockResolvedValue(undefined),
  };
  const storage = new MemoryStorage();
  const manager = new CustomerSessionManager(
    api,
    storage,
    () => new Date('2026-09-14T12:00:00.000Z'),
  );
  return { api, manager, session, storage };
}

describe('Customer mobile session', () => {
  it('persists exchanged material through the secure-storage abstraction', async () => {
    const { manager, session, storage } = fixture();
    await manager.completeAuthorization('authorization-code', 'v'.repeat(64));
    expect(storage.value).toEqual(session);
  });

  it('never treats an expired access token as a valid session', async () => {
    const { api, manager, session, storage } = fixture('2026-09-14T11:59:59.000Z');
    storage.value = session;
    await expect(manager.restore()).resolves.toMatchObject({ customer });
    expect(api.current).not.toHaveBeenCalled();
    expect(api.refresh).toHaveBeenCalledWith({ refreshToken: 'refresh-value' });
    expect(storage.value?.accessToken).toBe('refreshed-value');
  });

  it('clears local material on logout even when remote revocation fails', async () => {
    const { api, manager, session, storage } = fixture();
    storage.value = session;
    vi.mocked(api.revoke).mockRejectedValue(new Error('offline'));
    await expect(manager.logout()).rejects.toThrow('offline');
    expect(storage.value).toBeNull();
  });

  it('clears local material before a slow remote revocation finishes', async () => {
    const { api, manager, session, storage } = fixture();
    storage.value = session;
    let finishRevocation!: () => void;
    vi.mocked(api.revoke).mockReturnValue(
      new Promise<void>((resolve) => {
        finishRevocation = resolve;
      }),
    );

    const logout = manager.logout();
    await vi.waitFor(() => expect(api.revoke).toHaveBeenCalled());
    expect(storage.value).toBeNull();
    finishRevocation();
    await logout;
  });

  it('clears unusable material when refresh is rejected', async () => {
    const { api, manager, session, storage } = fixture('2026-09-14T11:59:59.000Z');
    storage.value = session;
    vi.mocked(api.refresh).mockRejectedValue(new Error('expired'));
    await expect(manager.restore()).resolves.toBeNull();
    expect(storage.value).toBeNull();
  });
});
