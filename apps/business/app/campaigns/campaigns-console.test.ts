import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { campaignScheduledInstant } from './campaigns-console';

describe('B14 local campaign scheduling', () => {
  const originalTimezone = process.env.TZ;

  beforeAll(() => {
    process.env.TZ = 'Europe/Paris';
  });

  afterAll(() => {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  });

  it('preserves the later UTC occurrence of a repeated local time', () => {
    expect(campaignScheduledInstant('2026-10-25T02:30', '2026-10-25T01:30:00.000Z')).toBe(
      '2026-10-25T01:30:00.000Z',
    );
  });

  it('rejects ambiguous and nonexistent local times without an existing instant', () => {
    expect(() => campaignScheduledInstant('2026-10-25T02:30', null)).toThrow(
      'CAMPAIGN_LOCAL_TIME_INVALID',
    );
    expect(() => campaignScheduledInstant('2027-03-28T02:30', null)).toThrow(
      'CAMPAIGN_LOCAL_TIME_INVALID',
    );
  });

  it('converts an unambiguous local time to UTC', () => {
    expect(campaignScheduledInstant('2027-03-28T03:30', null)).toBe('2027-03-28T01:30:00.000Z');
  });
});
