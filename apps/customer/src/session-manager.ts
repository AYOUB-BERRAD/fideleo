import {
  CustomerApiError,
  type CustomerApi,
  type CustomerAuthentication,
  type CustomerSession,
} from './api';
import { serverNow } from './server-clock';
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
  // Jeton de renouvellement illisible pour le serveur : il ne marchera jamais.
  'VALIDATION_FAILED',
]);

/** Le serveur refuse le jeton d'accès, mais le renouvellement peut encore réussir. */
function isAccessRefused(error: unknown): boolean {
  return (
    error instanceof CustomerApiError &&
    (error.code === 'AUTHENTICATION_REQUIRED' || error.code === 'SESSION_INVALID')
  );
}

function isDefinitivelyInactive(error: unknown): boolean {
  return error instanceof CustomerApiError && inactiveSessionCodes.has(error.code);
}

export class CustomerSessionManager {
  private generation = 0;
  private storageOperations: Promise<void> = Promise.resolve();
  private renewal: { refreshToken: string; result: Promise<CustomerAuthentication> } | null = null;

  constructor(
    private readonly api: CustomerApi,
    private readonly storage: CustomerSessionStorage,
    private readonly now: () => Date = () => new Date(serverNow()),
  ) {}

  private accessIsValid(session: StoredCustomerSession): boolean {
    return Date.parse(session.expiresAt) > this.now().getTime();
  }

  /** Un jeton de renouvellement ne sert qu'une fois : deux appels proches partagent la réponse. */
  private renew(refreshToken: string): Promise<CustomerAuthentication> {
    if (this.renewal?.refreshToken === refreshToken) return this.renewal.result;
    const renewal = { refreshToken, result: this.api.refresh({ refreshToken }) };
    this.renewal = renewal;
    // Gardé après un succès : un appel qui a lu l'ancien jeton juste avant l'enregistrement du
    // nouveau reçoit la même réponse. Oublié après un échec, pour pouvoir réessayer.
    renewal.result.catch(() => {
      if (this.renewal === renewal) this.renewal = null;
    });
    return renewal.result;
  }

  /** Efface la session seulement si le serveur la refuse ; sans réseau, le client reste connecté. */
  private async abandon(error: unknown, generation: number): Promise<null> {
    if (!this.isCurrent(generation)) return null;
    if (!isDefinitivelyInactive(error)) throw error;
    await this.clear(generation);
    return null;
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
    this.renewal = null;
    const generation = this.generation;
    const clear = this.clear(generation);
    const exchange = this.api.exchange({ code, codeVerifier });
    const [, authentication] = await Promise.all([clear, exchange]);
    if (!this.isCurrent(generation)) return null;
    return this.persist(authentication, generation);
  }

  /**
   * Session enregistrée sur l'appareil, ou `null` si elle n'existe plus. Rejette quand le serveur ne
   * répond pas : la session est alors gardée et l'appel peut être refait.
   */
  async restore(): Promise<CustomerSession | null> {
    const generation = this.generation;
    const stored = await this.load(generation);
    if (!stored) return null;
    try {
      if (this.accessIsValid(stored)) {
        try {
          const session = await this.api.current(stored.accessToken);
          return this.isCurrent(generation) ? session : null;
        } catch (error) {
          if (!this.isCurrent(generation) || !isAccessRefused(error)) throw error;
        }
      }
      const authentication = await this.renew(stored.refreshToken);
      if (!this.isCurrent(generation)) return null;
      return await this.persist(authentication, generation);
    } catch (error) {
      return this.abandon(error, generation);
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
      const authentication = await this.renew(stored.refreshToken);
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
    this.renewal = null;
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

  /** `null` : session terminée. Rejette sans réseau, sans déconnecter le client. */
  async accessToken(): Promise<string | null> {
    const generation = this.generation;
    const stored = await this.load(generation);
    if (!stored) return null;
    if (this.accessIsValid(stored)) {
      return this.isCurrent(generation) ? stored.accessToken : null;
    }
    try {
      const authentication = await this.renew(stored.refreshToken);
      if (!this.isCurrent(generation)) return null;
      const session = await this.persist(authentication, generation);
      return session ? authentication.session.accessToken : null;
    } catch (error) {
      return this.abandon(error, generation);
    }
  }
}
