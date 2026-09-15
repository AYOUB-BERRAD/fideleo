import type { CustomerSessions } from '../src/customer-sessions';

export class FakeCustomerSessions implements CustomerSessions {
  private unavailable(): Promise<never> {
    return Promise.reject(new Error('Customer sessions are not configured for this test.'));
  }

  exchangeCode(): Promise<never> {
    return this.unavailable();
  }

  refresh(): Promise<never> {
    return this.unavailable();
  }

  current(): Promise<never> {
    return this.unavailable();
  }

  recover(): Promise<never> {
    return this.unavailable();
  }

  eraseIdentity(): Promise<never> {
    return this.unavailable();
  }
}
