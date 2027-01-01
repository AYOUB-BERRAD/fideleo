import { describe, expect, it } from 'vitest';
import {
  cardDraft,
  isMoroccanPhone,
  joinUrl,
  loginHint,
  parseBusinessForm,
  parseCardForm,
  posterLine,
  storeDraft,
  whatsappShareUrl,
  categoryFor,
  parsePublicationForm,
} from './signup';

describe('FID-81 signup screens', () => {
  it('accepts Moroccan numbers only', () => {
    expect(isMoroccanPhone('6 12 34 56 78')).toBe(true);
    expect(isMoroccanPhone('0522-12-34-56')).toBe(true);
    expect(isMoroccanPhone('+33612345678')).toBe(false);
    expect(isMoroccanPhone('12345')).toBe(false);
  });

  it('parses the business form', () => {
    expect(
      parseBusinessForm({
        businessName: ' Café  Atlas ',
        activity: 'CAFE',
        city: 'Casablanca',
        district: '',
        whatsappPhone: '612345678',
      }),
    ).toEqual({
      businessName: 'Café Atlas',
      activity: 'CAFE',
      city: 'Casablanca',
      district: null,
      whatsappPhone: '612345678',
    });
    expect(
      parseBusinessForm({
        businessName: 'A',
        activity: 'BANK',
        city: 'X',
        whatsappPhone: '612345678',
      }),
    ).toBeNull();
    expect(
      parseBusinessForm({
        businessName: 'A',
        activity: 'CAFE',
        city: 'X',
        district: 'y'.repeat(81),
        whatsappPhone: '612345678',
      }),
    ).toBeNull();
  });

  it('bounds stamps and points', () => {
    expect(parseCardForm({ mode: 'STAMPS', count: 10, rewardName: 'Un café offert' })).toEqual({
      mode: 'STAMPS',
      count: 10,
      rewardName: 'Un café offert',
    });
    expect(parseCardForm({ mode: 'STAMPS', count: 2, rewardName: 'x' })).toBeNull();
    expect(parseCardForm({ mode: 'POINTS', count: 105, rewardName: 'x' })).toBeNull();
    expect(parseCardForm({ mode: 'POINTS', count: 100, rewardName: ' ' })).toBeNull();
  });

  it('builds onboarding drafts: stamps = VISITS, points = POINTS', () => {
    const store = storeDraft({}, 'Café Atlas');
    expect(store).toMatchObject({
      brand: { primaryColor: '#00838F' },
      store: { name: 'Café Atlas', code: 'principal', timezone: 'Africa/Casablanca' },
      teamDeferred: true,
    });
    const stamps = cardDraft(store, { mode: 'STAMPS', count: 10, rewardName: 'Un café offert' });
    expect(stamps.program).toEqual({ mode: 'VISITS', timezone: 'Africa/Casablanca' });
    expect(stamps.reward).toMatchObject({ costUnits: '10', stock: { mode: 'UNLIMITED' } });
    expect(posterLine(stamps)).toBe('10 passages = Un café offert');
    const points = cardDraft(store, { mode: 'POINTS', count: 200, rewardName: 'Une coupe' });
    expect(points.program).toEqual({
      mode: 'POINTS',
      timezone: 'Africa/Casablanca',
      pointsPerActivity: 10,
    });
    expect(posterLine(points)).toBe('200 points = Une coupe');
  });

  it('keeps an existing store draft when resuming', () => {
    const existing = { name: 'Atlas', code: 'atlas', timezone: 'UTC', hours: {} } as never;
    expect(storeDraft({ store: existing }, 'Autre').store).toBe(existing);
  });

  it('builds join and share links', () => {
    const url = joinUrl('https://app.fideleoo.ma/', '11111111-1111-4111-8111-111111111111');
    expect(url).toBe('https://app.fideleoo.ma/join/11111111-1111-4111-8111-111111111111');
    expect(whatsappShareUrl('Café Atlas', url)).toMatch(
      /^https:\/\/wa\.me\/\?text=Caf%C3%A9%20Atlas/u,
    );
  });

  it('publishes only complete information with an explicit consent (FID-98)', () => {
    const form = { city: ' Casablanca ', address: '12 rue du Parc', category: 'FOOD' };
    expect(parsePublicationForm({ ...form, consent: true })).toEqual({
      city: 'Casablanca',
      address: '12 rue du Parc',
      category: 'FOOD',
    });
    for (const input of [
      form,
      { ...form, consent: 'true' },
      { ...form, consent: true, address: ' ' },
      { ...form, consent: true, category: 'CAFE' },
      null,
    ])
      expect(parsePublicationForm(input)).toBeNull();
    expect(categoryFor('BARBER')).toBe('BEAUTY');
    expect(categoryFor(undefined)).toBe('OTHER');
  });

  it('only forwards a plausible e-mail to WorkOS', () => {
    expect(loginHint(' contact@cafeatlas.ma ')).toBe('contact@cafeatlas.ma');
    expect(loginHint('pas-un-email')).toBeUndefined();
    expect(loginHint(null)).toBeUndefined();
  });
});
