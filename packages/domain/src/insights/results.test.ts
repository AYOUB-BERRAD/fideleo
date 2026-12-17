import { describe, expect, it } from 'vitest';
import {
  buildBusinessResults,
  maximumResultsPeriodDays,
  periodDays,
  ResultsError,
  resultsPeriod,
} from './results';

describe('Business results period (FID-87)', () => {
  it('accepts 1 to 92 local days, bounds included, not starting in the future', () => {
    expect(resultsPeriod('2026-12-01', '2026-12-17', '2026-12-17')).toEqual({
      from: '2026-12-01',
      to: '2026-12-17',
      days: 17,
    });
    expect(resultsPeriod('2026-12-17', '2026-12-17', '2026-12-17').days).toBe(1);
    expect(resultsPeriod('2026-09-17', '2026-12-17', '2026-12-17').days).toBe(
      maximumResultsPeriodDays,
    );
    for (const [from, to] of [
      ['2026-09-16', '2026-12-17'],
      ['2026-12-18', '2026-12-20'],
      ['2026-12-10', '2026-12-09'],
      ['2026-02-30', '2026-03-01'],
      ['17/12/2026', '2026-12-17'],
    ] as const)
      expect(() => resultsPeriod(from, to, '2026-12-17'), `${from}..${to}`).toThrow(ResultsError);
  });

  it('lists every day of the period, across month ends', () => {
    expect(periodDays(resultsPeriod('2026-11-29', '2026-12-02', '2026-12-17'))).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
  });
});

describe('buildBusinessResults (FID-87)', () => {
  const period = resultsPeriod('2026-12-15', '2026-12-17', '2026-12-17');
  const asOf = new Date('2026-12-17T10:00:00.000Z');

  it('computes the return rate from measured counts and fills days without visits', () => {
    const results = buildBusinessResults({
      period,
      timezone: 'Africa/Casablanca',
      asOf,
      counts: {
        visits: 9,
        activeMembers: 6,
        returningMembers: 2,
        newMembers: 4,
        rewardsFulfilled: 1,
        daily: [
          { day: '2026-12-15', visits: 5, activeMembers: 4 },
          { day: '2026-12-17', visits: 4, activeMembers: 3 },
        ],
      },
    });
    expect(results.returnRate).toBe(0.333);
    expect(results.daily).toEqual([
      { day: '2026-12-15', visits: 5, activeMembers: 4 },
      { day: '2026-12-16', visits: 0, activeMembers: 0 },
      { day: '2026-12-17', visits: 4, activeMembers: 3 },
    ]);
    expect(results.asOf).toEqual(asOf);
  });

  it('shows no rate without active members and refuses inconsistent counts', () => {
    const empty = {
      visits: 0,
      activeMembers: 0,
      returningMembers: 0,
      newMembers: 0,
      rewardsFulfilled: 0,
      daily: [],
    };
    expect(
      buildBusinessResults({ period, timezone: 'UTC', asOf, counts: empty }).returnRate,
    ).toBeNull();
    for (const counts of [
      { ...empty, returningMembers: 1 },
      { ...empty, newMembers: 1 },
      { ...empty, visits: -1 },
      { ...empty, daily: [{ day: '2026-12-01', visits: 1, activeMembers: 1 }] },
    ])
      expect(() => buildBusinessResults({ period, timezone: 'UTC', asOf, counts })).toThrow(
        ResultsError,
      );
  });
});
