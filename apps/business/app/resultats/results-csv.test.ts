import { describe, expect, it } from 'vitest';
import { resultsCsv } from './results-csv';

const results = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  storeId: null,
  from: '2026-12-01',
  to: '2026-12-01',
  timezone: 'Africa/Casablanca',
  visits: 3,
  activeMembers: 3,
  returningMembers: 1,
  returnRate: 0.333,
  newMembers: 1,
  rewardsFulfilled: 0,
  daily: [{ day: '2026-12-01', visits: 3, activeMembers: 3 }],
  asOf: '2026-12-02T10:00:00.000Z',
};

describe('Results CSV (FID-61)', () => {
  it('writes counts for a French spreadsheet and neutralises formulas', () => {
    const csv = resultsCsv(
      results,
      {
        returnCohort: {
          from: '2026-10-31',
          to: '2026-10-31',
          windowDays: 30,
          members: 0,
          returned: 0,
          rate: null,
        },
        stores: [
          {
            storeId: '20000000-0000-4000-8000-000000000001',
            name: '=HYPERLINK("x";"y")',
            visits: 3,
            activeMembers: 3,
            returningMembers: 1,
            returnRate: 0.333,
            newMembers: 1,
            rewardsFulfilled: 0,
          },
        ],
      },
      'Tous les magasins',
    );
    expect(csv.startsWith('\uFEFFMagasin;Tous les magasins\r\n')).toBe(true);
    expect(csv).toContain('Taux de retour (%);33,3\r\n');
    expect(csv).toContain('Taux (%);\r\n');
    expect(csv).toContain(`"'=HYPERLINK(""x"";""y"")";3;3;1;33,3;1;0\r\n`);
    expect(csv).toContain('2026-12-01;3;3\r\n');
    expect(csv).not.toContain(results.tenantId);
  });

  it('still exports the measured period without the comparison', () => {
    expect(resultsCsv(results, null, 'Médina')).not.toContain('Retour à');
  });
});
