import { describe, expect, it } from 'vitest';
import { customerDirection, formatCustomerDate, normalizeCustomerLocale, translate } from './i18n';

describe('Customer FID-41 i18n', () => {
  it('normalizes locales and falls back to the French catalogue', () => {
    expect(normalizeCustomerLocale('ar-MR')).toBe('ar');
    expect(normalizeCustomerLocale('en-US')).toBe('fr');
    expect(translate('ar', 'noNotifications')).toBe('Aucune notification à afficher.');
  });

  it('exposes RTL direction and formats dates through Intl', () => {
    expect(customerDirection('ar')).toBe('rtl');
    expect(customerDirection('fr')).toBe('ltr');
    expect(formatCustomerDate('2026-09-24T12:00:00.000Z', 'fr')).not.toContain('2026-09-24T');
  });

  it('localizes the engagement entry action in Arabic', () => {
    expect(translate('ar', 'viewEngagement')).toBe('عرض مستوياتي وتحدياتي وسلاسلي');
  });
});
