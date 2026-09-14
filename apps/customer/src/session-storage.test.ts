import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureStore = vi.hoisted(() => ({
  deleteItemAsync: vi.fn<(key: string) => Promise<void>>(),
  getItemAsync: vi.fn<(key: string) => Promise<string | null>>(),
  setItemAsync:
    vi.fn<(key: string, value: string, options: { keychainAccessible: number }) => Promise<void>>(),
}));

vi.mock('expo-secure-store', () => ({
  ...secureStore,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
}));

import {
  ExpoSecureCustomerAuthorizationStorage,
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
