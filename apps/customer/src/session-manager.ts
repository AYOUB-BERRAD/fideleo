import {
  CustomerApiError,
  type CustomerApi,
  type CustomerAuthentication,
  type CustomerSession,
} from './api';
import type { CustomerSessionStorage, StoredCustomerSession } from './session-storage';

export type SessionReconciliation =
  | { status: 'ACTIVE'; session: CustomerSession }
  | { status: 'INACTIVE' }
  | { status: 'UNKNOWN' };

const inactiveSessionCodes = new Set([
  'AUTHENTICATION_REQUIRED',
  'CUSTOMER_CLOSED',
  'SESSION_INVALID',
  'SESSION_REVOKED',
]);

function isDefinitivelyInactive(error: unknown): boolean {
  return error instanceof CustomerApiError && inactiveSessionCodes.has(error.code);
}

export class CustomerSessionManager {
  private generation = 0;
  private storageOperations: Promise<void> = Promise.resolve();

  constructor(
    private readonly api: CustomerApi,
    private readonly storage: CustomerSessionStorage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private accessIsValid(session: StoredCustomerSession): boolean {
    return Date.parse(session.expiresAt) > this.now().getTime();
  }

  private isCurrent(generation: number): boolean {
    return this.generation === generation;
  }

  private enqueueStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.storageOperations.then(operation, operation);
    this.storageOperations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private load(generation: number): Promise<StoredCustomerSession | null> {
    return this.enqueueStorage(async () => {
      if (!this.isCurrent(generation)) return null;
      const stored = await this.storage.load();
      return this.isCurrent(generation) ? stored : null;
    });
  }

  private clear(generation: number): Promise<boolean> {
    return this.enqueueStorage(async () => {
      if (!this.isCurrent(generation)) return false;
      await this.storage.clear();
      return this.isCurrent(generation);
    });
  }

  private async persist(
    authentication: CustomerAuthentication,
    generation: number,
  ): Promise<CustomerSession | null> {
    const persisted = await this.enqueueStorage(async () => {
      if (!this.isCurrent(generation)) return false;
      await this.storage.save(authentication.session);
      return this.isCurrent(generation);
    });
    if (!persisted || !this.isCurrent(generation)) return null;
    return { customer: authentication.customer, authenticatedAt: null };
  }

  async completeAuthorization(code: string, codeVerifier: string): Promise<CustomerSession | null> {
    this.generation += 1;
    const generation = this.generation;
    const clear = this.clear(generation);
    const exchange = this.api.exchange({ code, codeVerifier });
    const [, authentication] = await Promise.all([clear, exchange]);
    if (!this.isCurrent(generation)) return null;
    return this.persist(authentication, generation);
  }

  async restore(): Promise<CustomerSession | null> {
    const generation = this.generation;
    const stored = await this.load(generation);
    if (!stored) return null;
    try {
      if (this.accessIsValid(stored)) {
        const session = await this.api.current(stored.accessToken);
        return this.isCurrent(generation) ? session : null;
      }
      const authentication = await this.api.refresh({ refreshToken: stored.refreshToken });
      if (!this.isCurrent(generation)) return null;
      return await this.persist(authentication, generation);
    } catch {
      await this.clear(generation);
      return null;
    }
  }

  async reconcileAfterUncertainLifecycle(): Promise<SessionReconciliation> {
    const generation = this.generation;
    const stored = await this.load(generation);
    if (!this.isCurrent(generation)) return { status: 'UNKNOWN' };
    if (!stored) return { status: 'INACTIVE' };
    try {
      if (this.accessIsValid(stored)) {
        const session = await this.api.current(stored.accessToken);
        return this.isCurrent(generation) ? { status: 'ACTIVE', session } : { status: 'UNKNOWN' };
      }
      const authentication = await this.api.refresh({ refreshToken: stored.refreshToken });
      if (!this.isCurrent(generation)) return { status: 'UNKNOWN' };
      const session = await this.persist(authentication, generation);
      return session ? { status: 'ACTIVE', session } : { status: 'UNKNOWN' };
    } catch (error) {
      if (!this.isCurrent(generation) || !isDefinitivelyInactive(error)) {
        return { status: 'UNKNOWN' };
      }
      return (await this.clear(generation)) ? { status: 'INACTIVE' } : { status: 'UNKNOWN' };
    }
  }

  async logout(): Promise<void> {
    this.generation += 1;
    const generation = this.generation;
    const stored = await this.enqueueStorage(async () => {
      if (!this.isCurrent(generation)) return null;
      const current = await this.storage.load();
      if (!this.isCurrent(generation)) return null;
      await this.storage.clear();
      return current;
    });
    if (stored && this.accessIsValid(stored)) await this.api.revoke(stored.accessToken);
  }

  async accessToken(): Promise<string | null> {
    const generation = this.generation;
    const stored = await this.load(generation);
    if (!stored) return null;
    if (this.accessIsValid(stored)) {
      return this.isCurrent(generation) ? stored.accessToken : null;
    }
    try {
      const authentication = await this.api.refresh({ refreshToken: stored.refreshToken });
      if (!this.isCurrent(generation)) return null;
      const session = await this.persist(authentication, generation);
      return session ? authentication.session.accessToken : null;
    } catch {
      await this.clear(generation);
      return null;
    }
  }
}
