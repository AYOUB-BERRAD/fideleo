export const supportedLocales = ['fr', 'ar'] as const;
export type CustomerLocale = (typeof supportedLocales)[number];

const fr = {
  profileTitle: 'Profil et confidentialité',
  notificationsTitle: 'Notifications',
  marketingEmail: 'Communications marketing par e-mail',
  enabled: 'Activé',
  disabled: 'Désactivé',
  refresh: 'Réessayer',
  forbiddenContent: 'Contenu indisponible ou non autorisé.',
  unavailableContent: 'Ce contenu n’est plus disponible.',
  permissionGranted: 'Les notifications sont autorisées sur cet appareil.',
  permissionDenied: 'Les notifications sont refusées dans les réglages de cet appareil.',
  permissionUndetermined: 'La permission de notification n’a pas encore été demandée.',
  noNotifications: 'Aucune notification à afficher.',
} as const;

type TranslationKey = keyof typeof fr;

const catalogues: Partial<Record<CustomerLocale, Partial<Record<TranslationKey, string>>>> = {
  fr,
  ar: {
    profileTitle: 'الملف الشخصي والخصوصية',
    notificationsTitle: 'الإشعارات',
  },
};

export function normalizeCustomerLocale(locale?: string | null): CustomerLocale {
  const language = locale?.trim().toLowerCase().split(/[-_]/u)[0];
  return language === 'ar' ? 'ar' : 'fr';
}

export function customerDirection(locale: CustomerLocale): 'ltr' | 'rtl' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

export function translate(locale: CustomerLocale, key: TranslationKey): string {
  return catalogues[locale]?.[key] ?? fr[key];
}

export function formatCustomerDate(value: string, locale: CustomerLocale): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar' : 'fr-FR', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
