import type { WeeklyHours } from '@fideleo/contracts';
import { describe, expect, it } from 'vitest';
import { copyToOpenDays, hoursProblem } from './week';

const closed: WeeklyHours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

describe('store hours (FID-99)', () => {
  it('accepts closed days and a midday break', () => {
    expect(hoursProblem(closed)).toBeNull();
    expect(
      hoursProblem({
        ...closed,
        friday: [
          { opensAt: '08:00', closesAt: '12:30' },
          { opensAt: '14:30', closesAt: '20:00' },
        ],
      }),
    ).toBeNull();
  });

  it('explains the first problem in plain words', () => {
    const day = (opensAt: string, closesAt: string) => ({
      ...closed,
      monday: [{ opensAt, closesAt }],
    });
    expect(hoursProblem(day('08:00', ''))).toBe('Lundi : indiquez l’ouverture et la fermeture.');
    expect(hoursProblem(day('18:00', '02:00'))).toContain('23:59');
    expect(
      hoursProblem({
        ...closed,
        sunday: [
          { opensAt: '08:00', closesAt: '13:00' },
          { opensAt: '12:00', closesAt: '20:00' },
        ],
      }),
    ).toContain('Dimanche');
  });

  it('copies a day to the open days only', () => {
    const interval = [{ opensAt: '09:00', closesAt: '19:00' }];
    const copied = copyToOpenDays(
      { ...closed, monday: interval, tuesday: [{ opensAt: '10:00', closesAt: '11:00' }] },
      'monday',
    );
    expect(copied.tuesday).toEqual(interval);
    expect(copied.sunday).toEqual([]);
  });
});
