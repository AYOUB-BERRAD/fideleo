import { describe, expect, it } from 'vitest';
import {
  createTenantBusinessProfile,
  merchantSlugBase,
  MerchantSignupError,
  normalizeMoroccanWhatsappPhone,
} from './merchant-signup';

const now = new Date('2026-12-15T12:00:00.000Z');
const tenantId = '018f0000-0000-7000-8000-000000000001';

describe('FID-81 merchant signup', () => {
  it.each([
    ['06 12 34 56 78', '+212612345678'],
    ['612345678', '+212612345678'],
    ['+212 7 12-34-56-78', '+212712345678'],
    ['00212522123456', '+212522123456'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeMoroccanWhatsappPhone(input)).toBe(expected);
  });

  it.each(['', '0812345678', '+33612345678', '06123456', '06 12 34 56 78 9'])(
    'rejects %s',
    (input) => {
      expect(() => normalizeMoroccanWhatsappPhone(input)).toThrow(MerchantSignupError);
    },
  );

  it('derives a readable slug base', () => {
    expect(merchantSlugBase('Café Atlas')).toBe('cafe-atlas');
    expect(merchantSlugBase('  Barbier  du  Riad!! ')).toBe('barbier-du-riad');
    expect(merchantSlugBase('مقهى')).toBe('commerce');
  });

  it('builds a trimmed profile', () => {
    const profile = createTenantBusinessProfile({
      tenantId,
      businessName: '  Café   Atlas ',
      activity: 'CAFE',
      city: ' Casablanca ',
      district: '  ',
      whatsappPhone: '0612345678',
      now,
    });
    expect(profile).toMatchObject({
      businessName: 'Café Atlas',
      activity: 'CAFE',
      city: 'Casablanca',
      district: null,
      whatsappPhone: '+212612345678',
    });
  });

  it('rejects an unknown activity or an empty name', () => {
    const base = {
      tenantId,
      businessName: 'Café',
      activity: 'CAFE',
      city: 'Rabat',
      whatsappPhone: '0612345678',
      now,
    };
    expect(() => createTenantBusinessProfile({ ...base, activity: 'BANK' })).toThrow(
      expect.objectContaining({ field: 'activity' }),
    );
    expect(() => createTenantBusinessProfile({ ...base, businessName: ' ' })).toThrow(
      expect.objectContaining({ field: 'businessName' }),
    );
  });
});
