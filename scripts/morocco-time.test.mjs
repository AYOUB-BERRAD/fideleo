import { describe, expect, it } from 'vitest';

// Le Maroc est revenu à GMT le 20 septembre 2026. Une version de Node plus ancienne garde GMT+1 :
// horaires, plafond d'envoi 21 h – 9 h et anniversaires seraient décalés d'une heure (FID-102).
describe('Heure du Maroc connue de Node', () => {
  const hour = (at) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Casablanca',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(at));

  it.each([
    ['2026-08-01T12:00:00Z', '13:00'],
    ['2026-10-01T12:00:00Z', '12:00'],
    ['2027-07-01T12:00:00Z', '12:00'],
  ])('%s donne %s', (at, expected) => {
    expect(hour(at)).toBe(expected);
  });
});
