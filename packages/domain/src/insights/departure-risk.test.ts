import { describe, expect, it } from 'vitest';
import { departureRisk, type DepartureRiskFacts } from './departure-risk';

const asOf = new Date('2027-01-01T12:00:00.000Z');
const ago = (days: number) => new Date(asOf.getTime() - days * 86_400_000);
const facts = (overrides: Partial<DepartureRiskFacts> = {}): DepartureRiskFacts => ({
  memberSince: ago(120),
  totalVisits: 10,
  lastVisitAt: ago(3),
  visitsLast30Days: 4,
  visitsPrevious30Days: 4,
  ...overrides,
});

describe('Departure risk H1 (FID-60, ADR-010)', () => {
  it('stays unknown without 60 days and 3 visits', () => {
    expect(departureRisk(facts({ memberSince: ago(59) }), asOf)).toMatchObject({
      level: 'UNKNOWN',
      score: null,
      factors: { memberDays: 59 },
    });
    expect(departureRisk(facts({ totalVisits: 2 }), asOf).level).toBe('UNKNOWN');
    expect(
      departureRisk(
        facts({ totalVisits: 0, lastVisitAt: null, visitsLast30Days: 0, visitsPrevious30Days: 0 }),
        asOf,
      ).level,
    ).toBe('UNKNOWN');
    expect(departureRisk(facts({ memberSince: ago(60), totalVisits: 3 }), asOf).level).toBe('LOW');
  });

  it.each([
    // [jours depuis la dernière visite, 30 derniers jours, 30 précédents, score, niveau]
    [0, 4, 4, 0, 'LOW'],
    [25, 1, 1, 29, 'LOW'],
    [21, 8, 30, 47, 'MEDIUM'],
    [30, 0, 30, 65, 'MEDIUM'],
    [35, 0, 2, 71, 'HIGH'],
    [200, 0, 0, 100, 'HIGH'],
    [3, 9, 2, 4, 'LOW'],
  ] as const)(
    'explains %i days away and %i after %i visits',
    (days, visitsLast30Days, visitsPrevious30Days, score, level) => {
      expect(
        departureRisk(
          facts({ lastVisitAt: ago(days), visitsLast30Days, visitsPrevious30Days }),
          asOf,
        ),
      ).toMatchObject({ version: 'H1', score, level, factors: { daysSinceLastVisit: days } });
    },
  );

  it('refuses impossible facts', () => {
    expect(() => departureRisk(facts({ totalVisits: -1 }), asOf)).toThrow(RangeError);
    expect(() => departureRisk(facts({ memberSince: new Date('x') }), asOf)).toThrow(RangeError);
  });
});
