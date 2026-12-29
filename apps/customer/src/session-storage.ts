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
const redemptionIntentKeyPrefix = 'fideleo.customer.redemption-intent.v1';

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

export interface PendingRedemptionIntent {
  customerId: string;
  membershipId: string;
  rewardVersionId: string;
  storeId: string;
  grantId: string | null;
  intentKey: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface CustomerRedemptionIntentStorage {
  load(customerId: string, membershipId: string): Promise<PendingRedemptionIntent | null>;
  save(intent: PendingRedemptionIntent): Promise<void>;
  clear(customerId: string, membershipId: string): Promise<void>;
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

// SecureStore n'accepte que lettres, chiffres, « . », « - » et « _ » : un « : » refusait toute
// réservation sur un vrai téléphone (FID-104).
function redemptionIntentStorageKey(customerId: string, membershipId: string): string {
  return `${redemptionIntentKeyPrefix}.${customerId}.${membershipId}`;
}

function parsedRedemptionIntent(value: string): PendingRedemptionIntent | null {
  try {
    const intent = JSON.parse(value) as Partial<PendingRedemptionIntent>;
    if (
      typeof intent.customerId !== 'string' ||
      typeof intent.membershipId !== 'string' ||
      typeof intent.rewardVersionId !== 'string' ||
      typeof intent.storeId !== 'string' ||
      (intent.grantId !== null && typeof intent.grantId !== 'string') ||
      typeof intent.intentKey !== 'string' ||
      typeof intent.idempotencyKey !== 'string' ||
      typeof intent.createdAt !== 'string' ||
      Number.isNaN(Date.parse(intent.createdAt))
    ) {
      return null;
    }
    return intent as PendingRedemptionIntent;
  } catch {
    return null;
  }
}

export class ExpoSecureCustomerRedemptionIntentStorage implements CustomerRedemptionIntentStorage {
  async load(customerId: string, membershipId: string): Promise<PendingRedemptionIntent | null> {
    const key = redemptionIntentStorageKey(customerId, membershipId);
    const value = await SecureStore.getItemAsync(key);
    if (!value) return null;
    const intent = parsedRedemptionIntent(value);
    if (!intent || intent.customerId !== customerId || intent.membershipId !== membershipId) {
      await SecureStore.deleteItemAsync(key);
      return null;
    }
    return intent;
  }

  save(intent: PendingRedemptionIntent): Promise<void> {
    return SecureStore.setItemAsync(
      redemptionIntentStorageKey(intent.customerId, intent.membershipId),
      JSON.stringify(intent),
      { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
    );
  }

  clear(customerId: string, membershipId: string): Promise<void> {
    return SecureStore.deleteItemAsync(redemptionIntentStorageKey(customerId, membershipId));
  }
}
