import { describe, expect, it } from 'vitest';
import {
  counterRedemptionRequestSchema,
  createRedemptionRequestSchema,
  customerRedemptionResponseSchema,
  fulfillRedemptionRequestSchema,
  parseDomainEvent,
} from './index';

describe('redemption contracts', () => {
  it('accepts only server-derived reservation input fields', () => {
    const request = {
      rewardVersionId: '10000000-0000-4000-8000-000000000001',
      storeId: '10000000-0000-4000-8000-000000000002',
      intentKey: '10000000-0000-4000-8000-000000000003',
    };
    expect(createRedemptionRequestSchema.parse(request)).toEqual(request);
    expect(() => createRedemptionRequestSchema.parse({ ...request, costUnits: '1' })).toThrow();
  });

  it('accepts only an opaque server nonce for Staff fulfillment', () => {
    expect(
      fulfillRedemptionRequestSchema.parse({ nonce: '0123456789abcdefghijklmnopqrstuv' }),
    ).toEqual({ nonce: '0123456789abcdefghijklmnopqrstuv' });
    expect(() =>
      fulfillRedemptionRequestSchema.parse({
        nonce: '10000000-0000-4000-8000-000000000001',
        redemptionId: '10000000-0000-4000-8000-000000000001',
      }),
    ).toThrow();
  });

  it('accepts only a card reading and a 4-digit withdrawal code at the counter (FID-85)', () => {
    const request = {
      resolutionId: '10000000-0000-4000-8000-000000000001',
      withdrawalCode: '0427',
    };
    expect(counterRedemptionRequestSchema.parse(request)).toEqual(request);
    for (const withdrawalCode of ['427', '04270', '04a7', ' 0427'])
      expect(() => counterRedemptionRequestSchema.parse({ ...request, withdrawalCode })).toThrow();
    expect(() =>
      counterRedemptionRequestSchema.parse({
        ...request,
        rewardVersionId: '10000000-0000-4000-8000-000000000002',
      }),
    ).toThrow();
  });

  it('keeps bigint quantities as decimal strings', () => {
    const parsed = customerRedemptionResponseSchema.parse({
      redemptionId: '10000000-0000-4000-8000-000000000001',
      intentKey: '10000000-0000-4000-8000-000000000009',
      rewardId: '10000000-0000-4000-8000-000000000002',
      rewardVersionId: '10000000-0000-4000-8000-000000000003',
      rewardVersion: 1,
      rewardName: 'Café',
      description: 'Un café',
      conditions: { kind: 'ALWAYS' },
      storeId: '10000000-0000-4000-8000-000000000004',
      storeName: 'Centre',
      grantId: null,
      unit: 'POINTS',
      costUnits: '9223372036854775807',
      status: 'RESERVED',
      redemptionState: 'RESERVED',
      reservedAt: '2030-01-01T00:00:00.000Z',
      expiresAt: '2030-01-01T00:10:00.000Z',
      cancelledAt: null,
      expiredAt: null,
      revision: '1',
    });
    expect(parsed.costUnits).toBe('9223372036854775807');
  });

  it('keeps the v1 status enum stable and exposes FULFILLED additively', () => {
    const base = {
      redemptionId: '10000000-0000-4000-8000-000000000001',
      intentKey: '10000000-0000-4000-8000-000000000009',
      rewardId: '10000000-0000-4000-8000-000000000002',
      rewardVersionId: '10000000-0000-4000-8000-000000000003',
      rewardVersion: 1,
      rewardName: 'Café',
      description: 'Un café',
      conditions: { kind: 'ALWAYS' },
      storeId: '10000000-0000-4000-8000-000000000004',
      storeName: 'Centre',
      grantId: null,
      unit: 'POINTS',
      costUnits: '1',
      reservedAt: '2030-01-01T00:00:00.000Z',
      expiresAt: '2030-01-01T00:10:00.000Z',
      cancelledAt: null,
      expiredAt: null,
      fulfilledAt: '2030-01-01T00:05:00.000Z',
      fulfillmentNonce: null,
      revision: '2',
    };
    expect(
      customerRedemptionResponseSchema.parse({
        ...base,
        status: 'EXPIRED',
        redemptionState: 'FULFILLED',
      }).redemptionState,
    ).toBe('FULFILLED');
    expect(() =>
      customerRedemptionResponseSchema.parse({ ...base, status: 'FULFILLED' }),
    ).toThrow();
  });

  it('registers the four durable transition events', () => {
    for (const [type, status] of [
      ['redemption.reserved', 'RESERVED'],
      ['redemption.cancelled', 'CANCELLED'],
      ['redemption.expired', 'EXPIRED'],
      ['redemption.fulfilled', 'FULFILLED'],
    ] as const) {
      expect(
        parseDomainEvent({
          eventId: '10000000-0000-4000-8000-000000000001',
          type,
          schemaVersion: 1,
          tenantId: '10000000-0000-4000-8000-000000000002',
          aggregateType: 'redemption',
          aggregateId: '10000000-0000-4000-8000-000000000003',
          aggregateVersion: '1',
          occurredAt: '2030-01-01T00:00:00.000Z',
          recordedAt: '2030-01-01T00:00:00.000Z',
          correlationId: '10000000-0000-4000-8000-000000000004',
          causationId: null,
          actorRef: 'customer:test',
          payload: {
            redemptionId: '10000000-0000-4000-8000-000000000003',
            membershipId: '10000000-0000-4000-8000-000000000005',
            rewardVersionId: '10000000-0000-4000-8000-000000000006',
            storeId: '10000000-0000-4000-8000-000000000007',
            grantId: null,
            unit: 'POINTS',
            costUnits: '0',
            reservedAt: '2030-01-01T00:00:00.000Z',
            expiresAt: '2030-01-01T00:10:00.000Z',
            ...(status === 'FULFILLED' ? { fulfilledAt: '2030-01-01T00:05:00.000Z' } : {}),
            status,
          },
        }).type,
      ).toBe(type);
    }
  });
});
