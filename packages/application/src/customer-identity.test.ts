import type { Customer, CustomerRepository } from '@fideleo/domain';
import { describe, expect, it } from 'vitest';
import { ResolveCustomerIdentity } from './customer-identity';

class MemoryCustomerRepository implements CustomerRepository {
  private readonly customers = new Map<string, Customer>();

  async resolve(candidate: Customer): Promise<Customer> {
    const key = `${candidate.provider}:${candidate.subject}`;
    const existing = this.customers.get(key);
    if (existing) {
      const updated = {
        ...existing,
        verifiedEmail: candidate.verifiedEmail,
        emailVerifiedAt: candidate.emailVerifiedAt,
        updatedAt: candidate.updatedAt,
      };
      this.customers.set(key, updated);
      return updated;
    }
    this.customers.set(key, candidate);
    return candidate;
  }

  async findByExternalIdentity(provider: string, subject: string): Promise<Customer | null> {
    return this.customers.get(`${provider}:${subject}`) ?? null;
  }
}

describe('ResolveCustomerIdentity', () => {
  it('keeps the same Customer when the provider email changes', async () => {
    const repository = new MemoryCustomerRepository();
    let nextId = 0;
    const ids = ['1d84350f-8923-43c7-a05a-fc74ef579ac9', '206d8b52-18c6-41fc-b873-118c68c9fe2b'];
    const resolver = new ResolveCustomerIdentity({
      repository,
      newId: () => ids[nextId++]!,
      now: () => new Date('2026-09-14T12:00:00Z'),
    });
    const common = {
      provider: 'workos',
      subject: 'user_01H',
      emailVerified: true as const,
      verifiedAt: new Date('2026-09-14T11:59:00Z'),
    };

    const first = await resolver.execute({ ...common, email: 'first@example.test' });
    const second = await resolver.execute({ ...common, email: 'changed@example.test' });

    expect(second.id).toBe(first.id);
    expect(second.verifiedEmail).toBe('changed@example.test');
  });
});
