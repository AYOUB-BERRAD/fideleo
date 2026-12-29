import type { components } from '@fideleo/api-client';
import { describe, expect, it, vi } from 'vitest';
import { CustomerApiError, type CustomerApi } from './api';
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

const customerB: components['schemas']['Customer'] = {
  ...customer,
  id: '1d84350f-8923-43c7-a05a-fc74ef579aca',
  verifiedEmail: 'customer-b@example.test',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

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

const expiredSessionA: StoredCustomerSession = {
  accessToken: 'access-a',
  refreshToken: 'refresh-a',
  expiresAt: '2026-09-14T11:59:59.000Z',
};

const sessionB: StoredCustomerSession = {
  accessToken: 'access-b',
  refreshToken: 'refresh-b',
  expiresAt: '2026-09-14T14:00:00.000Z',
};

function authentication(
  session: StoredCustomerSession,
  authenticatedCustomer = customer,
): components['schemas']['CustomerAuthentication'] {
  return { customer: authenticatedCustomer, session };
}

describe('Customer mobile session', () => {
  it('reconciles a current session as active without changing stored credentials', async () => {
    const { manager, session, storage } = fixture();
    storage.value = session;

    await expect(manager.reconcileAfterUncertainLifecycle()).resolves.toMatchObject({
      status: 'ACTIVE',
      session: { customer },
    });
    expect(storage.value).toEqual(session);
  });

  it('keeps current credentials when lifecycle reconciliation cannot reach the network', async () => {
    const { api, manager, session, storage } = fixture();
    storage.value = session;
    vi.mocked(api.current).mockRejectedValue(
      new CustomerApiError('NETWORK_ERROR', 'network unavailable'),
    );

    await expect(manager.reconcileAfterUncertainLifecycle()).resolves.toEqual({
      status: 'UNKNOWN',
    });
    expect(storage.value).toEqual(session);
  });

  it('clears current credentials when lifecycle reconciliation proves revocation', async () => {
    const { api, manager, session, storage } = fixture();
    storage.value = session;
    vi.mocked(api.current).mockRejectedValue(
      new CustomerApiError('SESSION_REVOKED', 'session revoked'),
    );

    await expect(manager.reconcileAfterUncertainLifecycle()).resolves.toEqual({
      status: 'INACTIVE',
    });
    expect(storage.value).toBeNull();
  });

  it('keeps an expired session refresh token when reconciliation is offline', async () => {
    const { api, manager, storage } = fixture();
    storage.value = expiredSessionA;
    vi.mocked(api.refresh).mockRejectedValue(
      new CustomerApiError('IDENTITY_PROVIDER_UNAVAILABLE', 'provider unavailable'),
    );

    await expect(manager.reconcileAfterUncertainLifecycle()).resolves.toEqual({
      status: 'UNKNOWN',
    });
    expect(storage.value).toEqual(expiredSessionA);
  });

  it('clears an expired session when refresh is explicitly invalid', async () => {
    const { api, manager, storage } = fixture();
    storage.value = expiredSessionA;
    vi.mocked(api.refresh).mockRejectedValue(
      new CustomerApiError('SESSION_INVALID', 'refresh session invalid'),
    );

    await expect(manager.reconcileAfterUncertainLifecycle()).resolves.toEqual({
      status: 'INACTIVE',
    });
    expect(storage.value).toBeNull();
  });

  it('persists refreshed credentials when lifecycle reconciliation succeeds', async () => {
    const { manager, storage } = fixture();
    storage.value = expiredSessionA;

    await expect(manager.reconcileAfterUncertainLifecycle()).resolves.toMatchObject({
      status: 'ACTIVE',
      session: { customer },
    });
    expect(storage.value?.accessToken).toBe('refreshed-value');
    expect(storage.value?.refreshToken).toBe('refresh-value');
  });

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
    vi.mocked(api.refresh).mockRejectedValue(new CustomerApiError('SESSION_INVALID', 'expired'));
    await expect(manager.restore()).resolves.toBeNull();
    expect(storage.value).toBeNull();
  });

  it.each([
    ['sans réseau', new TypeError('Network request failed')],
    ['serveur en panne', new CustomerApiError('NETWORK_ERROR', 'bad gateway')],
    ['WorkOS en panne', new CustomerApiError('IDENTITY_PROVIDER_UNAVAILABLE', 'down')],
  ])('keeps the customer signed in when the app opens %s', async (_label, error) => {
    const valid = fixture();
    valid.storage.value = valid.session;
    vi.mocked(valid.api.current).mockRejectedValueOnce(error);
    await expect(valid.manager.restore()).rejects.toBe(error);
    expect(valid.storage.value).toEqual(valid.session);
    await expect(valid.manager.restore()).resolves.toMatchObject({ customer });

    const expired = fixture();
    expired.storage.value = expiredSessionA;
    vi.mocked(expired.api.refresh).mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    await expect(expired.manager.restore()).rejects.toBe(error);
    await expect(expired.manager.accessToken()).rejects.toBe(error);
    expect(expired.storage.value).toEqual(expiredSessionA);
    await expect(expired.manager.accessToken()).resolves.toBe('refreshed-value');
  });

  it('renews once for simultaneous requests because a refresh token is single-use', async () => {
    const { api, manager, storage } = fixture();
    storage.value = expiredSessionA;
    await expect(Promise.all([manager.accessToken(), manager.accessToken()])).resolves.toEqual([
      'refreshed-value',
      'refreshed-value',
    ]);
    expect(api.refresh).toHaveBeenCalledOnce();
  });

  it('renews a token refused by the server although the phone clock says it is valid', async () => {
    const { api, manager, session, storage } = fixture();
    storage.value = session;
    vi.mocked(api.current).mockRejectedValueOnce(
      new CustomerApiError('AUTHENTICATION_REQUIRED', 'expired'),
    );
    await expect(manager.restore()).resolves.toMatchObject({ customer });
    expect(storage.value?.accessToken).toBe('refreshed-value');
  });

  it('does not let a successful stale access-token refresh replace a newer login', async () => {
    const { api, manager, storage } = fixture();
    const refreshA = deferred<components['schemas']['CustomerAuthentication']>();
    storage.value = expiredSessionA;
    vi.mocked(api.refresh).mockReturnValueOnce(refreshA.promise);
    vi.mocked(api.exchange).mockResolvedValueOnce(authentication(sessionB, customerB));

    const oldAccessToken = manager.accessToken();
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalled());
    await manager.logout();
    await manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    refreshA.resolve(authentication({ ...expiredSessionA, expiresAt: sessionB.expiresAt }));

    await expect(oldAccessToken).resolves.toBeNull();
    expect(storage.value).toEqual(sessionB);
  });

  it('does not let a failed stale access-token refresh clear a newer login', async () => {
    const { api, manager, storage } = fixture();
    const refreshA = deferred<components['schemas']['CustomerAuthentication']>();
    storage.value = expiredSessionA;
    vi.mocked(api.refresh).mockReturnValueOnce(refreshA.promise);
    vi.mocked(api.exchange).mockResolvedValueOnce(authentication(sessionB, customerB));

    const oldAccessToken = manager.accessToken();
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalled());
    await manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    refreshA.reject(new Error('late refresh failure'));

    await expect(oldAccessToken).resolves.toBeNull();
    expect(storage.value).toEqual(sessionB);
  });

  it.each([
    ['success', true],
    ['failure', false],
  ] as const)('ignores a stale restore %s after a newer login', async (_label, succeeds) => {
    const { api, manager, storage } = fixture();
    const refreshA = deferred<components['schemas']['CustomerAuthentication']>();
    storage.value = expiredSessionA;
    vi.mocked(api.refresh).mockReturnValueOnce(refreshA.promise);
    vi.mocked(api.exchange).mockResolvedValueOnce(authentication(sessionB, customerB));

    const oldRestore = manager.restore();
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalled());
    if (succeeds) await manager.logout();
    await manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    if (succeeds) {
      refreshA.resolve(authentication({ ...expiredSessionA, expiresAt: sessionB.expiresAt }));
    } else {
      refreshA.reject(new Error('late restore failure'));
    }

    await expect(oldRestore).resolves.toBeNull();
    expect(storage.value).toEqual(sessionB);
  });

  it('does not persist an authorization completed after a newer login', async () => {
    const { api, manager, storage } = fixture();
    const authorizationA = deferred<components['schemas']['CustomerAuthentication']>();
    vi.mocked(api.exchange)
      .mockReturnValueOnce(authorizationA.promise)
      .mockResolvedValueOnce(authentication(sessionB, customerB));

    const oldAuthorization = manager.completeAuthorization('authorization-a', 'a'.repeat(64));
    await vi.waitFor(() => expect(api.exchange).toHaveBeenCalledTimes(1));
    await manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    authorizationA.resolve(authentication(expiredSessionA));

    await expect(oldAuthorization).resolves.toBeNull();
    expect(storage.value).toEqual(sessionB);
  });

  it('keeps storage empty when a refresh finishes after logout', async () => {
    const { api, manager, storage } = fixture();
    const refreshA = deferred<components['schemas']['CustomerAuthentication']>();
    storage.value = expiredSessionA;
    vi.mocked(api.refresh).mockReturnValueOnce(refreshA.promise);

    const oldAccessToken = manager.accessToken();
    await vi.waitFor(() => expect(api.refresh).toHaveBeenCalled());
    await manager.logout();
    refreshA.resolve(authentication({ ...expiredSessionA, expiresAt: sessionB.expiresAt }));

    await expect(oldAccessToken).resolves.toBeNull();
    expect(storage.value).toBeNull();
  });

  it.each([
    ['slow', false],
    ['failed', true],
  ] as const)('keeps a newer login during a %s obsolete revocation', async (_label, fails) => {
    const { api, manager, session, storage } = fixture();
    const revocationA = deferred<void>();
    storage.value = session;
    vi.mocked(api.revoke).mockReturnValueOnce(revocationA.promise);
    vi.mocked(api.exchange).mockResolvedValueOnce(authentication(sessionB, customerB));

    const logoutA = manager.logout();
    await vi.waitFor(() => expect(api.revoke).toHaveBeenCalledWith(session.accessToken));
    await manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    if (fails) revocationA.reject(new Error('late revocation failure'));
    else revocationA.resolve();

    if (fails) await expect(logoutA).rejects.toThrow('late revocation failure');
    else await expect(logoutA).resolves.toBeUndefined();
    expect(storage.value).toEqual(sessionB);
  });

  it('serializes delayed storage mutations so an in-flight stale save cannot win', async () => {
    const oldSave = deferred<void>();
    class DelayedStorage extends MemoryStorage {
      saveCalls = 0;
      override async save(session: StoredCustomerSession) {
        this.saveCalls += 1;
        if (this.saveCalls === 1) await oldSave.promise;
        await super.save(session);
      }
    }
    const storage = new DelayedStorage();
    storage.value = expiredSessionA;
    const { api } = fixture();
    vi.mocked(api.refresh).mockResolvedValueOnce(
      authentication({ ...expiredSessionA, expiresAt: sessionB.expiresAt }),
    );
    vi.mocked(api.exchange).mockResolvedValueOnce(authentication(sessionB, customerB));
    const manager = new CustomerSessionManager(
      api,
      storage,
      () => new Date('2026-09-14T12:00:00.000Z'),
    );

    const oldAccessToken = manager.accessToken();
    await vi.waitFor(() => expect(storage.saveCalls).toBe(1));
    const loginB = manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    oldSave.resolve();

    await expect(oldAccessToken).resolves.toBeNull();
    await expect(loginB).resolves.toMatchObject({ customer: customerB });
    expect(storage.value).toEqual(sessionB);
  });

  it('serializes a delayed logout clear before persisting a newer login', async () => {
    const oldClear = deferred<void>();
    class DelayedStorage extends MemoryStorage {
      clearCalls = 0;
      override async clear() {
        this.clearCalls += 1;
        if (this.clearCalls === 1) await oldClear.promise;
        await super.clear();
      }
    }
    const storage = new DelayedStorage();
    const { api, session } = fixture();
    storage.value = session;
    vi.mocked(api.exchange).mockResolvedValueOnce(authentication(sessionB, customerB));
    const manager = new CustomerSessionManager(
      api,
      storage,
      () => new Date('2026-09-14T12:00:00.000Z'),
    );

    const logoutA = manager.logout();
    await vi.waitFor(() => expect(storage.clearCalls).toBe(1));
    const loginB = manager.completeAuthorization('authorization-b', 'b'.repeat(64));
    oldClear.resolve();

    await expect(logoutA).resolves.toBeUndefined();
    await expect(loginB).resolves.toMatchObject({ customer: customerB });
    expect(storage.value).toEqual(sessionB);
  });
});
