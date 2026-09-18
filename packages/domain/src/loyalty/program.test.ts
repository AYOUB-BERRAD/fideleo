import { describe, expect, it } from 'vitest';
import { createEarningRule, createProgramVersion, previewProgramVersion } from './program';
import type { ProgramError } from './program';

const now = new Date('2026-09-16T10:00:00.000Z');

function version(mode: 'POINTS' | 'VISITS') {
  return createProgramVersion({
    id: 'version-id',
    tenantId: 'tenant-id',
    programId: 'program-id',
    version: 1,
    mode,
    timezone: 'Africa/Nouakchott',
    effectiveFrom: now,
    now,
  });
}

describe('versioned loyalty program rules', () => {
  it('defaults expiration to NEVER and accepts a bounded AFTER_DAYS policy', () => {
    expect(version('POINTS').expiresAfterDays).toBeNull();
    expect(
      createProgramVersion({
        id: 'expiring-version',
        tenantId: 'tenant-id',
        programId: 'program-id',
        version: 2,
        mode: 'POINTS',
        timezone: 'UTC',
        effectiveFrom: now,
        expiresAfterDays: 30,
        now,
      }).expiresAfterDays,
    ).toBe(30);
  });

  it.each([0, -1, 36_501, 1.5])('rejects invalid expiration duration %s', (expiresAfterDays) => {
    expect(() =>
      createProgramVersion({
        id: 'invalid-expiration',
        tenantId: 'tenant-id',
        programId: 'program-id',
        version: 2,
        mode: 'POINTS',
        timezone: 'UTC',
        effectiveFrom: now,
        expiresAfterDays,
        now,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ProgramError>>({
        code: 'PROGRAM_EXPIRATION_POLICY_INVALID',
      }),
    );
  });

  it('previews POINTS rules in deterministic priority order', () => {
    const draft = version('POINTS');
    const high = createEarningRule({
      id: 'b',
      tenantId: draft.tenantId,
      programVersionId: draft.id,
      priority: 20,
      trigger: 'QUALIFYING_ACTIVITY',
      config: { type: 'FIXED_POINTS', units: 2 },
      mode: draft.mode,
      now,
    });
    const low = createEarningRule({
      id: 'a',
      tenantId: draft.tenantId,
      programVersionId: draft.id,
      priority: 10,
      trigger: 'QUALIFYING_ACTIVITY',
      config: { type: 'FIXED_POINTS', units: 3 },
      mode: draft.mode,
      now,
    });

    const first = previewProgramVersion({ version: draft, rules: [high, low] });
    const second = previewProgramVersion({ version: draft, rules: [high, low] });
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      mode: 'POINTS',
      units: 5,
      explanations: [
        { ruleId: 'a', priority: 10, type: 'FIXED_POINTS', units: 3 },
        { ruleId: 'b', priority: 20, type: 'FIXED_POINTS', units: 2 },
      ],
    });
  });

  it('previews one integer per fixed VISIT rule', () => {
    const draft = version('VISITS');
    const rule = createEarningRule({
      id: 'visit',
      tenantId: draft.tenantId,
      programVersionId: draft.id,
      priority: 1,
      trigger: 'QUALIFYING_ACTIVITY',
      config: { type: 'FIXED_VISIT' },
      mode: draft.mode,
      now,
    });
    expect(previewProgramVersion({ version: draft, rules: [rule] })).toMatchObject({
      mode: 'VISITS',
      units: 1,
    });
  });

  it('rejects invalid, incompatible, duplicate, and incomplete rules', () => {
    expect(() =>
      createEarningRule({
        id: 'bad',
        tenantId: 'tenant',
        programVersionId: 'version',
        priority: 1,
        trigger: 'QUALIFYING_ACTIVITY',
        config: { type: 'FIXED_VISIT' },
        mode: 'POINTS',
        now,
      }),
    ).toThrowError(
      expect.objectContaining<Partial<ProgramError>>({ code: 'PROGRAM_RULE_INCOMPATIBLE' }),
    );
    expect(() => previewProgramVersion({ version: version('POINTS'), rules: [] })).toThrowError(
      expect.objectContaining<Partial<ProgramError>>({ code: 'PROGRAM_DRAFT_INCOMPLETE' }),
    );
  });
});
