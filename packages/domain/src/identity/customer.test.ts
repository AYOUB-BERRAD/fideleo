import { describe, expect, it } from 'vitest';
import { createCustomer, reconstituteCustomer } from './customer';

const now = new Date('2026-09-14T12:00:00Z');

describe('Customer identity', () => {
  it('uses a verified provider subject as the canonical global identity', () => {
    expect(
      createCustomer({
        id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        identity: {
          provider: 'WORKOS',
          subject: 'user_01H',
          email: ' Customer@Example.test ',
          emailVerified: true,
          verifiedAt: now,
        },
        now,
      }),
    ).toMatchObject({
      provider: 'workos',
      subject: 'user_01H',
      verifiedEmail: 'customer@example.test',
      status: 'ACTIVE',
    });
  });

  it('cannot promote an unverified client-supplied coordinate', () => {
    expect(() =>
      createCustomer({
        id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
        identity: {
          provider: 'workos',
          subject: 'user_01H',
          email: 'customer@example.test',
          emailVerified: false,
          verifiedAt: now,
        } as never,
        now,
      }),
    ).toThrowError(expect.objectContaining({ code: 'CUSTOMER_IDENTITY_UNVERIFIED' }));
  });

  it('requires the internal Fideleo identifier to be a UUID', () => {
    expect(() =>
      createCustomer({
        id: 'provider-user-id',
        identity: {
          provider: 'workos',
          subject: 'user_01H',
          email: 'customer@example.test',
          emailVerified: true,
          verifiedAt: now,
        },
        now,
      }),
    ).toThrowError(expect.objectContaining({ code: 'CUSTOMER_STATE_INVALID' }));
  });

  it('rejects an invalid persisted lifecycle state', () => {
    const customer = createCustomer({
      id: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
      identity: {
        provider: 'workos',
        subject: 'user_01H',
        email: 'customer@example.test',
        emailVerified: true,
        verifiedAt: now,
      },
      now,
    });
    expect(() => reconstituteCustomer({ ...customer, status: 'CLOSED' })).toThrowError(
      expect.objectContaining({ code: 'CUSTOMER_STATE_INVALID' }),
    );
  });
});
