import { describe, expect, it } from 'vitest';
import { createAcceptedActivity } from './activity';

const base = {
  id: 'd1f3f8d2-c762-444b-924c-ce20ca257ec3',
  tenantId: 'ae16f773-e7e1-48c8-87b5-a92e22352acc',
  membershipId: '1d84350f-8923-43c7-a05a-fc74ef579ac9',
  storeId: 'b55d8ceb-5e67-423c-8eff-6ba4b0904a1f',
  programVersionId: '29cc5eab-02da-4161-ab33-5591955fe405',
  sourceRef: 'staff:visit:42',
  occurredAt: new Date('2026-09-16T10:00:00Z'),
  receivedAt: new Date('2026-09-16T10:00:01Z'),
  unit: 'POINTS' as const,
  earnedQuantity: 7n,
};

describe('Activity', () => {
  it('creates only the closed Staff VISIT shape', () => {
    expect(
      createAcceptedActivity({
        ...base,
        kind: 'VISIT',
        source: 'STAFF',
        observedMinor: null,
        currency: null,
      }),
    ).toMatchObject({ status: 'ACCEPTED', earnedQuantity: 7n });
  });

  it('accepts lossless POS bigint observations without changing the gain', () => {
    expect(
      createAcceptedActivity({
        ...base,
        kind: 'PURCHASE',
        source: 'POS',
        observedMinor: 9_007_199_254_740_993n,
        currency: 'MRU',
      }),
    ).toMatchObject({ observedMinor: 9_007_199_254_740_993n, earnedQuantity: 7n });
  });

  it('accepts a POS VISIT only without amount or currency', () => {
    expect(
      createAcceptedActivity({
        ...base,
        kind: 'VISIT',
        source: 'POS',
        observedMinor: null,
        currency: null,
      }),
    ).toMatchObject({ source: 'POS', kind: 'VISIT' });
    expect(() =>
      createAcceptedActivity({
        ...base,
        kind: 'VISIT',
        source: 'POS',
        observedMinor: 1n,
        currency: 'MAD',
      }),
    ).toThrow();
  });

  it('rejects malformed source pairs, amounts and currencies', () => {
    expect(() =>
      createAcceptedActivity({
        ...base,
        kind: 'PURCHASE',
        source: 'POS',
        observedMinor: 0n,
        currency: 'ZZZ',
      }),
    ).toThrow();
    expect(() =>
      createAcceptedActivity({
        ...base,
        kind: 'VISIT',
        source: 'STAFF',
        observedMinor: 1n,
        currency: 'EUR',
      }),
    ).toThrow();
    expect(() =>
      createAcceptedActivity({
        ...base,
        kind: 'VISIT',
        source: 'STAFF',
        observedMinor: null,
        currency: null,
        unit: 'MONEY' as never,
      }),
    ).toThrow();
  });
});
