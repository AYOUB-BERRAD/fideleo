import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureStore = vi.hoisted(() => ({
  deleteItemAsync: vi.fn<(key: string) => Promise<void>>(),
  getItemAsync: vi.fn<(key: string) => Promise<string | null>>(),
  setItemAsync:
    vi.fn<(key: string, value: string, options: { keychainAccessible: number }) => Promise<void>>(),
}));

// Même contrôle que la vraie bibliothèque : elle refuse toute clé avec un autre caractère.
vi.mock('expo-secure-store', () => {
  const checked = (key: string) => {
    if (!/^[\w.-]+$/u.test(key)) throw new Error('Invalid key provided to SecureStore.');
    return key;
  };
  return {
    deleteItemAsync: async (key: string) => secureStore.deleteItemAsync(checked(key)),
    getItemAsync: async (key: string) => secureStore.getItemAsync(checked(key)),
    setItemAsync: async (key: string, value: string, options: { keychainAccessible: number }) =>
      secureStore.setItemAsync(checked(key), value, options),
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  };
});

import {
  ExpoSecureCustomerAuthorizationStorage,
  ExpoSecureCustomerRedemptionIntentStorage,
  ExpoSecureCustomerSessionStorage,
} from './session-storage';

const session = {
  accessToken: 'fixture-access-token',
  refreshToken: 'fixture-refresh-token',
  expiresAt: '2030-01-01T00:00:00.000Z',
};

describe('Expo Customer secure session storage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('centralizes session material in device-only secure storage', async () => {
    secureStore.setItemAsync.mockResolvedValue(undefined);
    const storage = new ExpoSecureCustomerSessionStorage();

    await storage.save(session);

    expect(secureStore.setItemAsync).toHaveBeenCalledWith(
      'fideleo.customer.session.v1',
      JSON.stringify(session),
      { keychainAccessible: 1 },
    );
  });

  it('loads valid material and clears malformed material', async () => {
    const storage = new ExpoSecureCustomerSessionStorage();
    secureStore.getItemAsync.mockResolvedValueOnce(JSON.stringify(session));
    await expect(storage.load()).resolves.toEqual(session);

    secureStore.getItemAsync.mockResolvedValueOnce('{"accessToken":"incomplete"}');
    secureStore.deleteItemAsync.mockResolvedValue(undefined);
    await expect(storage.load()).resolves.toBeNull();
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith('fideleo.customer.session.v1');
  });

  it('deletes all local session material on clear', async () => {
    secureStore.deleteItemAsync.mockResolvedValue(undefined);
    await new ExpoSecureCustomerSessionStorage().clear();
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith('fideleo.customer.session.v1');
  });
});

describe('Expo pending authorization storage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('persists state and verifier in a separate device-only slot and clears them after use', async () => {
    const authorization = {
      codeVerifier: 'v'.repeat(64),
      createdAt: '2026-09-14T12:00:00.000Z',
      state: 'state-fixture',
    };
    secureStore.setItemAsync.mockResolvedValue(undefined);
    secureStore.getItemAsync.mockResolvedValue(JSON.stringify(authorization));
    secureStore.deleteItemAsync.mockResolvedValue(undefined);
    const storage = new ExpoSecureCustomerAuthorizationStorage();

    await storage.save(authorization);
    await expect(storage.load()).resolves.toEqual(authorization);
    await storage.clear();

    expect(secureStore.setItemAsync).toHaveBeenCalledWith(
      'fideleo.customer.authorization.v1',
      JSON.stringify(authorization),
      { keychainAccessible: 1 },
    );
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith('fideleo.customer.authorization.v1');
  });
});

describe('Expo pending Redemption intention storage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('isolates a recoverable intention by Customer and Membership in device-only storage', async () => {
    const intent = {
      customerId: '10000000-0000-4000-8000-000000000001',
      membershipId: '10000000-0000-4000-8000-000000000002',
      rewardVersionId: '10000000-0000-4000-8000-000000000003',
      storeId: '10000000-0000-4000-8000-000000000004',
      grantId: null,
      intentKey: '10000000-0000-4000-8000-000000000005',
      idempotencyKey: '10000000-0000-4000-8000-000000000006',
      createdAt: '2026-09-20T12:00:00.000Z',
    };
    const key = `fideleo.customer.redemption-intent.v1.${intent.customerId}.${intent.membershipId}`;
    secureStore.setItemAsync.mockResolvedValue(undefined);
    secureStore.getItemAsync.mockResolvedValue(JSON.stringify(intent));
    secureStore.deleteItemAsync.mockResolvedValue(undefined);
    const storage = new ExpoSecureCustomerRedemptionIntentStorage();

    await storage.save(intent);
    await expect(storage.load(intent.customerId, intent.membershipId)).resolves.toEqual(intent);
    await storage.clear(intent.customerId, intent.membershipId);

    expect(secureStore.setItemAsync).toHaveBeenCalledWith(key, JSON.stringify(intent), {
      keychainAccessible: 1,
    });
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(key);
  });

  it('rejects material stored under a different Customer or Membership scope', async () => {
    const storage = new ExpoSecureCustomerRedemptionIntentStorage();
    secureStore.getItemAsync.mockResolvedValue(
      JSON.stringify({
        customerId: '10000000-0000-4000-8000-000000000099',
        membershipId: '10000000-0000-4000-8000-000000000098',
        rewardVersionId: '10000000-0000-4000-8000-000000000003',
        storeId: '10000000-0000-4000-8000-000000000004',
        grantId: null,
        intentKey: '10000000-0000-4000-8000-000000000005',
        idempotencyKey: '10000000-0000-4000-8000-000000000006',
        createdAt: '2026-09-20T12:00:00.000Z',
      }),
    );
    secureStore.deleteItemAsync.mockResolvedValue(undefined);

    await expect(
      storage.load('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'),
    ).resolves.toBeNull();
    expect(secureStore.deleteItemAsync).toHaveBeenCalledTimes(1);
  });
});
