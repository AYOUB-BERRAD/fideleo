import { describe, expect, it } from 'vitest';
import { fulfillmentRefusalMessage, visitRefusalMessage } from './operation-messages';
import { failureMessage } from './offline-visits';
import { createServerClock } from './server-clock';

const server = Date.parse('2026-12-27T12:00:00.000Z');

describe('Heure du serveur en caisse (FID-103)', () => {
  it.each([3_600_000, -3_600_000])('corrige une tablette décalée de %d ms', (shift) => {
    const clock = createServerClock(() => server + shift);
    expect(clock.now()).toBe(server + shift);
    clock.observe('Sun, 27 Dec 2026 12:00:00 GMT');
    expect(clock.now()).toBe(server);
  });

  it('ignore un petit écart, une heure absente et suit un réglage corrigé', () => {
    let shift = 60_000;
    const clock = createServerClock(() => server + shift);
    clock.observe('Sun, 27 Dec 2026 12:00:00 GMT');
    clock.observe(null);
    clock.observe('hier');
    expect(clock.now()).toBe(server);
    shift = 900;
    clock.observe('Sun, 27 Dec 2026 12:00:00 GMT');
    expect(clock.now()).toBe(server + 900);
  });
});

describe('Messages de refus en caisse (FID-103)', () => {
  it('distingue un refus certain d’un résultat incertain', () => {
    expect(visitRefusalMessage(409, 'ACTIVITY_VISIT_TOO_SOON')).toContain('moins de 10 minutes');
    expect(visitRefusalMessage(409, 'STORE_NOT_OPERATIONAL')).toContain('magasin');
    expect(visitRefusalMessage(422, 'ACTIVITY_INVALID')).toContain('Passage refusé');
    expect(visitRefusalMessage(401, 'SESSION_EXPIRED')).toContain('Rechargez');
    for (const status of [429, 500, 503]) {
      expect(visitRefusalMessage(status, 'X')).toBeNull();
      expect(fulfillmentRefusalMessage(status, 'X')).toBeNull();
    }
    expect(fulfillmentRefusalMessage(409, 'REDEMPTION_INVALID')).toContain('non remise');
    expect(failureMessage({ status: 409, code: 'ACTIVITY_VISIT_TOO_SOON' })).toContain(
      'Déjà compté',
    );
  });
});
