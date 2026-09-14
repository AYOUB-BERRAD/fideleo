import type { components } from '@fideleo/api-client';
import * as SecureStore from 'expo-secure-store';

export type StoredCustomerSession = components['schemas']['CustomerSessionTokens'];

export interface CustomerSessionStorage {
  load(): Promise<StoredCustomerSession | null>;
  save(session: StoredCustomerSession): Promise<void>;
  clear(): Promise<void>;
}

const sessionKey = 'fideleo.customer.session.v1';
const authorizationKey = 'fideleo.customer.authorization.v1';

export interface PendingCustomerAuthorization {
  codeVerifier: string;
  createdAt: string;
  state: string;
}

export interface CustomerAuthorizationStorage {
  load(): Promise<PendingCustomerAuthorization | null>;
  save(authorization: PendingCustomerAuthorization): Promise<void>;
  clear(): Promise<void>;
}

function parsedSession(value: string): StoredCustomerSession | null {
  try {
    const session = JSON.parse(value) as Partial<StoredCustomerSession>;
    if (
      typeof session.accessToken !== 'string' ||
      typeof session.refreshToken !== 'string' ||
      typeof session.expiresAt !== 'string' ||
      Number.isNaN(Date.parse(session.expiresAt))
    ) {
      return null;
    }
    return session as StoredCustomerSession;
  } catch {
    return null;
  }
}

export class ExpoSecureCustomerSessionStorage implements CustomerSessionStorage {
  async load(): Promise<StoredCustomerSession | null> {
    const value = await SecureStore.getItemAsync(sessionKey);
    if (!value) return null;
    const session = parsedSession(value);
    if (!session) await this.clear();
    return session;
  }

  save(session: StoredCustomerSession): Promise<void> {
    return SecureStore.setItemAsync(sessionKey, JSON.stringify(session), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  }

  clear(): Promise<void> {
    return SecureStore.deleteItemAsync(sessionKey);
  }
}

function parsedAuthorization(value: string): PendingCustomerAuthorization | null {
  try {
    const authorization = JSON.parse(value) as Partial<PendingCustomerAuthorization>;
    if (
      typeof authorization.codeVerifier !== 'string' ||
      authorization.codeVerifier.length < 43 ||
      typeof authorization.state !== 'string' ||
      authorization.state.length === 0 ||
      typeof authorization.createdAt !== 'string' ||
      Number.isNaN(Date.parse(authorization.createdAt))
    ) {
      return null;
    }
    return authorization as PendingCustomerAuthorization;
  } catch {
    return null;
  }
}

export class ExpoSecureCustomerAuthorizationStorage implements CustomerAuthorizationStorage {
  async load(): Promise<PendingCustomerAuthorization | null> {
    const value = await SecureStore.getItemAsync(authorizationKey);
    if (!value) return null;
    const authorization = parsedAuthorization(value);
    if (!authorization) await this.clear();
    return authorization;
  }

  save(authorization: PendingCustomerAuthorization): Promise<void> {
    return SecureStore.setItemAsync(authorizationKey, JSON.stringify(authorization), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  }

  clear(): Promise<void> {
    return SecureStore.deleteItemAsync(authorizationKey);
  }
}
