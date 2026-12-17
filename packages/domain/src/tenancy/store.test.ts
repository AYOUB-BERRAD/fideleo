import { describe, expect, it } from 'vitest';
import { createTenant } from './tenant';
import {
  assertStoreBelongsToTenant,
  assertStoreOperational,
  createStore,
  normalizeGoogleReviewUrl,
  normalizeStoreCode,
  reconstituteStore,
  resolveStoreBrand,
  StoreError,
  updateStore,
  validateTimezone,
  validateWeeklyHours,
  type WeeklyHours,
} from './store';

const now = new Date('2026-09-13T10:00:00.000Z');
const hours: WeeklyHours = {
  monday: [{ opensAt: '09:00', closesAt: '18:00' }],
  tuesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  wednesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  thursday: [{ opensAt: '09:00', closesAt: '18:00' }],
  friday: [{ opensAt: '09:00', closesAt: '18:00' }],
  saturday: [],
  sunday: [],
};

function store(brandOverride: { primaryColor: string } | null = null) {
  return createStore({
    id: '431cc2a5-166e-4c11-8295-fc9151281269',
    tenantId: '3623af8c-703c-4ab7-a769-81e7e4d92140',
    name: 'Boutique Centre',
    code: ' Centre Ville ',
    timezone: 'Africa/Nouakchott',
    hours,
    brandOverride,
    now,
  });
}

describe('Store', () => {
  it('accepts only https Google review links and lets the owner remove them (FID-86)', () => {
    expect(normalizeGoogleReviewUrl(' https://g.page/r/CabcDEF123/review ')).toBe(
      'https://g.page/r/CabcDEF123/review',
    );
    expect(
      normalizeGoogleReviewUrl('https://search.google.com/local/writereview?placeid=ChIJ123'),
    ).toBe('https://search.google.com/local/writereview?placeid=ChIJ123');
    expect(normalizeGoogleReviewUrl('https://maps.app.goo.gl/AbCd')).toBe(
      'https://maps.app.goo.gl/AbCd',
    );
    expect(normalizeGoogleReviewUrl('')).toBeNull();
    expect(normalizeGoogleReviewUrl(null)).toBeNull();
    for (const refused of [
      'http://g.page/r/abc/review',
      'https://g.page.evil.test/r/abc',
      'https://evil.test/?u=https://g.page',
      'https://user:secret@g.page/r/abc',
      'https://g.page:8443/r/abc',
      'javascript:alert(1)',
      'https://g.page/r/a b',
      `https://g.page/r/${'a'.repeat(500)}`,
    ])
      expect(() => normalizeGoogleReviewUrl(refused), refused).toThrow(StoreError);

    const created = store();
    expect(created.googleReviewUrl).toBeNull();
    const withLink = updateStore(
      created,
      { googleReviewUrl: 'https://g.page/r/CabcDEF123/review' },
      now,
    );
    expect(withLink).toMatchObject({
      googleReviewUrl: 'https://g.page/r/CabcDEF123/review',
      version: 2n,
    });
    expect(updateStore(withLink, { name: 'Centre' }, now).googleReviewUrl).toBe(
      'https://g.page/r/CabcDEF123/review',
    );
    expect(updateStore(withLink, { googleReviewUrl: null }, now).googleReviewUrl).toBeNull();
    expect(reconstituteStore(withLink)).toEqual(withLink);
  });

  it('creates an active store and reconstitutes all configuration', () => {
    const created = store();
    expect(created).toMatchObject({ code: 'centre-ville', status: 'ACTIVE', version: 1n });
    expect(reconstituteStore(created)).toEqual(created);
  });

  it('validates normalized codes, IANA timezones, and weekly intervals', () => {
    expect(normalizeStoreCode(' Réseau Paris 01 ')).toBe('reseau-paris-01');
    expect(validateTimezone('Europe/Paris')).toBe('Europe/Paris');
    expect(() => validateTimezone('Mars/Olympus')).toThrow('valid IANA');
    expect(() =>
      validateWeeklyHours({
        ...hours,
        monday: [
          { opensAt: '09:00', closesAt: '12:00' },
          { opensAt: '11:00', closesAt: '13:00' },
        ],
      }),
    ).toThrow('Overlapping');
  });

  it('updates status and refuses operations for a suspended store', () => {
    const suspended = updateStore(
      store(),
      { status: 'SUSPENDED' },
      new Date('2026-09-13T11:00:00Z'),
    );
    expect(suspended).toMatchObject({ status: 'SUSPENDED', version: 2n });
    expect(suspended.suspendedAt?.toISOString()).toBe('2026-09-13T11:00:00.000Z');
    expect(() => assertStoreOperational(suspended)).toThrow('Store is not operational');
  });

  it('enforces tenant scope and resolves tenant inheritance or a full store override', () => {
    const tenant = createTenant({
      id: '3623af8c-703c-4ab7-a769-81e7e4d92140',
      name: 'Maison Délice',
      slug: 'maison-delice',
      locale: 'fr-FR',
      brandConfiguration: { primaryColor: '#123ABC' },
      now,
    });

    expect(resolveStoreBrand(store(), tenant)).toEqual({
      configuration: { primaryColor: '#123ABC' },
      source: 'TENANT',
    });
    expect(resolveStoreBrand(store({ primaryColor: '#654321' }), tenant)).toEqual({
      configuration: { primaryColor: '#654321' },
      source: 'STORE',
    });
    expect(() =>
      assertStoreBelongsToTenant(store(), '3aa17a55-51dd-4ca3-ab9e-1ba49984ebac'),
    ).toThrow('does not belong');
  });
});
