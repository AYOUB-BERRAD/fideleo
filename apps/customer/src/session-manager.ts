import type { CustomerApi, CustomerAuthentication, CustomerSession } from './api';
import type { CustomerSessionStorage, StoredCustomerSession } from './session-storage';

export class CustomerSessionManager {
  constructor(
    private readonly api: CustomerApi,
    private readonly storage: CustomerSessionStorage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private accessIsValid(session: StoredCustomerSession): boolean {
    return Date.parse(session.expiresAt) > this.now().getTime();
  }

  private async persist(authentication: CustomerAuthentication): Promise<CustomerSession> {
    await this.storage.save(authentication.session);
    return { customer: authentication.customer, authenticatedAt: null };
  }

  async completeAuthorization(code: string, codeVerifier: string): Promise<CustomerSession> {
    return this.persist(await this.api.exchange({ code, codeVerifier }));
  }

  async restore(): Promise<CustomerSession | null> {
    const stored = await this.storage.load();
    if (!stored) return null;
    try {
      if (this.accessIsValid(stored)) return await this.api.current(stored.accessToken);
      return await this.persist(await this.api.refresh({ refreshToken: stored.refreshToken }));
    } catch {
      await this.storage.clear();
      return null;
    }
  }

  async logout(): Promise<void> {
    const stored = await this.storage.load();
    try {
      if (stored && this.accessIsValid(stored)) await this.api.revoke(stored.accessToken);
    } finally {
      await this.storage.clear();
    }
  }

  async accessToken(): Promise<string | null> {
    const stored = await this.storage.load();
    if (!stored) return null;
    if (this.accessIsValid(stored)) return stored.accessToken;
    try {
      const authentication = await this.api.refresh({ refreshToken: stored.refreshToken });
      await this.storage.save(authentication.session);
      return authentication.session.accessToken;
    } catch {
      await this.storage.clear();
      return null;
    }
  }
}
