import { describe, expect, it } from 'vitest';
import {
  calculateQualifyingUnits,
  selectTier,
  validateTierDefinitions,
  type TierDefinition,
} from './tier';

const id = (suffix: string) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;
const tiers: TierDefinition[] = [
  {
    id: id('1'),
    tenantId: id('9'),
    programVersionId: id('8'),
    rank: 1,
    name: 'Bronze',
    threshold: 0n,
    windowDays: 365,
    benefits: [],
  },
  {
    id: id('2'),
    tenantId: id('9'),
    programVersionId: id('8'),
    rank: 2,
    name: 'Silver',
    threshold: 100n,
    windowDays: 365,
    benefits: [],
  },
  {
    id: id('3'),
    tenantId: id('9'),
    programVersionId: id('8'),
    rank: 3,
    name: 'Gold',
    threshold: 500n,
    windowDays: 365,
    benefits: [],
  },
];

describe('loyalty tiers', () => {
  it('selects no tier, exact thresholds, and the highest eligible tier', () => {
    expect(selectTier(tiers.slice(1), 99n)).toBeNull();
    expect(selectTier(tiers, 100n)?.name).toBe('Silver');
    expect(selectTier(tiers, 620n)?.name).toBe('Gold');
  });

  it('uses the inclusive 365-day boundary and excludes older activities', () => {
    const asOf = new Date('2026-09-26T12:00:00.000Z');
    expect(
      calculateQualifyingUnits(
        [
          { occurredAt: new Date('2025-09-26T12:00:00.000Z'), earnedQuantity: 100n, reversals: [] },
          { occurredAt: new Date('2025-09-26T11:59:59.999Z'), earnedQuantity: 900n, reversals: [] },
          { occurredAt: asOf, earnedQuantity: 25n, reversals: [] },
        ],
        asOf,
      ),
    ).toBe(125n);
  });

  it('nets reversals without allowing a negative contribution', () => {
    const asOf = new Date('2026-09-26T12:00:00.000Z');
    expect(
      calculateQualifyingUnits(
        [
          {
            occurredAt: asOf,
            earnedQuantity: 500n,
            reversals: [
              { occurredAt: asOf, quantity: 200n },
              { occurredAt: asOf, quantity: 400n },
            ],
          },
        ],
        asOf,
      ),
    ).toBe(0n);
  });

  it('is independent from reward and expiration debits because only Activities are inputs', () => {
    const asOf = new Date('2026-09-26T12:00:00.000Z');
    const activities = [{ occurredAt: asOf, earnedQuantity: 100n, reversals: [] }];
    expect(calculateQualifyingUnits(activities, asOf)).toBe(100n);
  });

  it('accepts PostgreSQL integer bounds and rejects values above them', () => {
    const bounded: TierDefinition = {
      ...tiers[0]!,
      rank: 2_147_483_647,
      threshold: 9_223_372_036_854_775_807n,
    };
    expect(() => validateTierDefinitions([bounded])).not.toThrow();
    expect(() => validateTierDefinitions([{ ...bounded, rank: 2_147_483_648 }])).toThrowError(
      /ranks/iu,
    );
    expect(() =>
      validateTierDefinitions([{ ...bounded, threshold: 9_223_372_036_854_775_808n }]),
    ).toThrowError(/threshold/iu);
  });
});
