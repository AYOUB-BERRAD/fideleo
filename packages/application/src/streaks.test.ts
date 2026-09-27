import { describe, expect, it, vi } from 'vitest';
import type { StreakGateway, StreakRuleDefinition } from '@fideleo/domain';
import { ReplaceStreakRuleDefinitions } from './streaks';

const rule: StreakRuleDefinition = {
  id: 'df40d1be-d9bd-48f8-a751-0af796af7d9b',
  tenantId: 'fc0f8b4d-f1dd-4640-baae-5717aac098a2',
  programVersionId: '54e7317c-490b-4846-85d2-8df19ea2890d',
  name: 'Three weeks',
  period: 'WEEKLY',
  timezone: 'Europe/Paris',
  targetPeriods: 3,
  bonusUnits: 5n,
};

describe('ReplaceStreakRuleDefinitions', () => {
  it('validates before delegating to the gateway', async () => {
    const replaceDefinitions = vi.fn(async () => [rule]);
    const gateway = { replaceDefinitions } as unknown as StreakGateway;
    const operation = new ReplaceStreakRuleDefinitions(gateway);
    await expect(
      operation.execute({
        tenantId: rule.tenantId,
        programId: 'ab6485ee-8ea4-4926-ac36-454d1f79bec0',
        versionId: rule.programVersionId,
        rules: [rule],
      }),
    ).resolves.toEqual([rule]);
    expect(replaceDefinitions).toHaveBeenCalledOnce();
  });

  it('does not call persistence for invalid bounds', () => {
    const replaceDefinitions = vi.fn();
    const gateway = { replaceDefinitions } as unknown as StreakGateway;
    const operation = new ReplaceStreakRuleDefinitions(gateway);
    expect(() =>
      operation.execute({
        tenantId: rule.tenantId,
        programId: 'ab6485ee-8ea4-4926-ac36-454d1f79bec0',
        versionId: rule.programVersionId,
        rules: [{ ...rule, targetPeriods: 0 }],
      }),
    ).toThrow(/invalid/iu);
    expect(replaceDefinitions).not.toHaveBeenCalled();
  });
});
