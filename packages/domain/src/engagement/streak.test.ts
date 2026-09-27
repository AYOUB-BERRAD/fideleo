import { describe, expect, it } from 'vitest';
import { StreakError, validateStreakRuleDefinitions } from './streak';

const rule = {
  id: '9a2a40d6-e376-4bdf-9856-32a940399419',
  tenantId: 'fd9a6834-794d-4610-814c-95890bd086f2',
  programVersionId: 'a1612b35-cbcc-423d-98b9-3b04584519f8',
  name: 'Visites quotidiennes',
  period: 'DAILY' as const,
  timezone: 'Europe/Paris',
  targetPeriods: 3,
  bonusUnits: 10n,
};

describe('streak rules', () => {
  it('accepts bounded daily and weekly definitions', () => {
    expect(() =>
      validateStreakRuleDefinitions([
        rule,
        { ...rule, period: 'WEEKLY', targetPeriods: 2_147_483_647, bonusUnits: 0n },
      ]),
    ).not.toThrow();
  });

  it.each([
    { targetPeriods: 0 },
    { targetPeriods: 2_147_483_648 },
    { bonusUnits: -1n },
    { bonusUnits: 9_223_372_036_854_775_808n },
    { timezone: '' },
    { name: ' padded ' },
  ])('rejects invalid bounds: %o', (change) => {
    expect(() => validateStreakRuleDefinitions([{ ...rule, ...change }])).toThrow(StreakError);
  });
});
