import { describe, expect, it } from 'vitest';
import type { Customer } from './customer';
import {
  CUSTOMER_EXPORT_TTL_MS,
  createCustomerExportGrant,
  erasedCustomerEmail,
  erasedCustomerSubject,
  reconstituteCustomerErasureTombstone,
} from './customer-data-rights';

const customer: Customer = {
  id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  provider: 'workos',
  subject: 'user-sensitive',
  verifiedEmail: 'customer@example.test',
  emailVerifiedAt: new Date('2026-09-15T10:00:00Z'),
  status: 'ACTIVE',
  createdAt: new Date('2026-09-15T10:00:00Z'),
  updatedAt: new Date('2026-09-15T10:00:00Z'),
  closedAt: null,
};

describe('Customer data rights', () => {
  it('creates a ten-minute export grant only for an active Customer', () => {
    const issuedAt = new Date('2026-09-15T12:00:00Z');
    expect(
      createCustomerExportGrant({
        id: 'cbba852b-57e1-4ad0-b995-554d2a87db7a',
        customer,
        issuedAt,
      }),
    ).toEqual({
      id: 'cbba852b-57e1-4ad0-b995-554d2a87db7a',
      customerId: customer.id,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + CUSTOMER_EXPORT_TTL_MS),
    });
    expect(() =>
      createCustomerExportGrant({
        id: 'cbba852b-57e1-4ad0-b995-554d2a87db7a',
        customer: { ...customer, status: 'CLOSED', closedAt: issuedAt },
        issuedAt,
      }),
    ).toThrowError(expect.objectContaining({ code: 'CUSTOMER_CLOSED' }));
  });

  it('derives stable non-routable erasure placeholders only from the opaque UUID', () => {
    expect(erasedCustomerSubject(customer.id)).toBe(`erased:${customer.id}`);
    expect(erasedCustomerEmail(customer.id)).toBe(`erased+${customer.id}@example.invalid`);
    expect(`${erasedCustomerSubject(customer.id)} ${erasedCustomerEmail(customer.id)}`).not.toMatch(
      /user-sensitive|customer@example\.test/iu,
    );
  });

  it('validates and clones the versioned external tombstone', () => {
    const erasedAt = new Date('2026-09-15T12:00:00Z');
    expect(
      reconstituteCustomerErasureTombstone({
        schemaVersion: 1,
        customerId: customer.id,
        erasedAt,
      }),
    ).toEqual({ schemaVersion: 1, customerId: customer.id, erasedAt });
    expect(() =>
      reconstituteCustomerErasureTombstone({
        schemaVersion: 2,
        customerId: customer.id,
        erasedAt,
      } as never),
    ).toThrowError(expect.objectContaining({ code: 'CUSTOMER_ERASURE_INVALID' }));
  });
});
