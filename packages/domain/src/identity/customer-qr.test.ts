import type { Customer } from './customer';
import { createCustomerQrToken } from './customer-qr';
import { describe, expect, it } from 'vitest';

const issuedAt = new Date('2026-09-15T10:00:00.000Z');
const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'customer-subject',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: issuedAt,
  status: 'ACTIVE',
  createdAt: issuedAt,
  updatedAt: issuedAt,
  closedAt: null,
};

describe('Customer QR token', () => {
  it('accepts a SHA-256 hash and a strictly later server expiry', () => {
    expect(
      createCustomerQrToken({
        id: '6f80b492-298b-4b27-9179-47ed41389b30',
        customer,
        tokenHash: 'a'.repeat(64),
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 60_000),
      }),
    ).toMatchObject({ customerId: customer.id, tokenHash: 'a'.repeat(64) });
  });

  it('rejects invalid hashes, expiry boundaries, and closed Customers', () => {
    const base = {
      id: '6f80b492-298b-4b27-9179-47ed41389b30',
      customer,
      tokenHash: 'a'.repeat(64),
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    };
    expect(() => createCustomerQrToken({ ...base, tokenHash: 'plaintext' })).toThrow();
    expect(() => createCustomerQrToken({ ...base, expiresAt: issuedAt })).toThrow();
    expect(() =>
      createCustomerQrToken({
        ...base,
        customer: { ...customer, status: 'CLOSED', closedAt: issuedAt },
      }),
    ).toThrow();
  });
});
