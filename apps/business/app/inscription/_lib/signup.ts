/**
 * Inscription commerçant en 4 écrans (FID-81, ADR-016 proposé) : règles partagées par les pages,
 * les routes serveur et les tests. Aucun appel réseau ici.
 */
import type {
  BusinessActivity,
  DirectoryStoreInput,
  MerchantOnboardingDraft,
} from '@fideleo/contracts';

export const activities: ReadonlyArray<{ id: BusinessActivity; label: string }> = [
  { id: 'CAFE', label: 'Café' },
  { id: 'BARBER', label: 'Barbier' },
  { id: 'BEAUTY_INSTITUTE', label: 'Institut' },
  { id: 'DRY_CLEANING', label: 'Pressing' },
  { id: 'BAKERY', label: 'Boulangerie' },
  { id: 'CAR_WASH', label: 'Lavage auto' },
  { id: 'GYM', label: 'Salle de sport' },
  { id: 'OTHER', label: 'Autre' },
];

export const SIGNUP_TIMEZONE = 'Africa/Casablanca';
export const SIGNUP_PRIMARY_COLOR = '#00838F';
export const MAIN_STORE_CODE = 'principal';
/** Points gagnés à chaque passage quand le commerçant choisit les points. */
export const POINTS_PER_VISIT = 10;

export const stampLimits = { min: 3, max: 20, initial: 10 } as const;
export const pointLimits = { min: 20, max: 1000, step: 10, initial: 100 } as const;

const closedWeek = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

export interface BusinessForm {
  businessName: string;
  activity: BusinessActivity;
  city: string;
  district: string | null;
  whatsappPhone: string;
}

export type CardMode = 'STAMPS' | 'POINTS';

export interface CardForm {
  mode: CardMode;
  /** Tampons ou points à réunir pour une récompense. */
  count: number;
  rewardName: string;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\s+/gu, ' ');
  return trimmed.length >= 1 && trimmed.length <= max && !/\p{Cc}/u.test(trimmed) ? trimmed : null;
}

/** Même règle que l'API : mobile ou fixe marocain, avec ou sans +212 / 0. */
export function isMoroccanPhone(value: string): boolean {
  return /^(?:\+212|00212|0)?[5-7]\d{8}$/u.test(value.replace(/[\s.\-()]/gu, ''));
}

export function parseBusinessForm(value: unknown): BusinessForm | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const businessName = text(input.businessName, 120);
  const city = text(input.city, 80);
  const district =
    input.district === undefined || input.district === '' ? null : text(input.district, 80);
  const activity = activities.find(({ id }) => id === input.activity)?.id;
  const whatsappPhone = typeof input.whatsappPhone === 'string' ? input.whatsappPhone.trim() : '';
  if (!businessName || !city || !activity || !isMoroccanPhone(whatsappPhone)) return null;
  if (input.district !== undefined && input.district !== '' && district === null) return null;
  return { businessName, activity, city, district, whatsappPhone };
}

export function parseCardForm(value: unknown): CardForm | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const mode = input.mode === 'STAMPS' || input.mode === 'POINTS' ? input.mode : null;
  const count =
    typeof input.count === 'number' && Number.isInteger(input.count) ? input.count : NaN;
  const rewardName = text(input.rewardName, 120);
  if (!mode || !rewardName) return null;
  const limits = mode === 'STAMPS' ? stampLimits : pointLimits;
  if (!(count >= limits.min && count <= limits.max)) return null;
  if (mode === 'POINTS' && count % pointLimits.step !== 0) return null;
  return { mode, count, rewardName };
}

/** Brouillon d'onboarding de l'écran 2 : enseigne et magasin principal, équipe plus tard. */
export function storeDraft(
  current: MerchantOnboardingDraft,
  businessName: string,
): MerchantOnboardingDraft {
  return {
    ...current,
    brand: current.brand ?? { primaryColor: SIGNUP_PRIMARY_COLOR },
    store: current.store ?? {
      name: businessName,
      code: MAIN_STORE_CODE,
      timezone: SIGNUP_TIMEZONE,
      hours: closedWeek,
    },
    teamDeferred: true,
  };
}

export function rewardDescription(card: CardForm): string {
  return card.mode === 'STAMPS'
    ? `${card.count} tampons, 1 par passage : ${card.rewardName}.`
    : `${card.count} points, ${POINTS_PER_VISIT} par passage : ${card.rewardName}.`;
}

/** Brouillon d'onboarding de l'écran 3 : tampons = VISITS, points = POINTS. */
export function cardDraft(
  current: MerchantOnboardingDraft,
  card: CardForm,
): MerchantOnboardingDraft {
  return {
    ...current,
    program:
      card.mode === 'STAMPS'
        ? { mode: 'VISITS', timezone: SIGNUP_TIMEZONE }
        : { mode: 'POINTS', timezone: SIGNUP_TIMEZONE, pointsPerActivity: POINTS_PER_VISIT },
    reward: {
      name: card.rewardName,
      description: rewardDescription(card),
      costUnits: String(card.count),
      conditions: { kind: 'ALWAYS' },
      stock: { mode: 'UNLIMITED' },
    },
    teamDeferred: true,
  };
}

/** Ce que l'affiche annonce : « 10 passages = Un café offert ». */
export function posterLine(draft: MerchantOnboardingDraft): string {
  const reward = draft.reward;
  if (!reward) return '';
  const unit = draft.program?.mode === 'POINTS' ? 'points' : 'passages';
  return `${reward.costUnits} ${unit} = ${reward.name}`;
}

export type StoreCategory = DirectoryStoreInput['category'];

export const storeCategories: ReadonlyArray<{ id: StoreCategory; label: string }> = [
  { id: 'FOOD', label: 'Alimentation et restauration' },
  { id: 'BEAUTY', label: 'Beauté et bien-être' },
  { id: 'SERVICES', label: 'Services' },
  { id: 'RETAIL', label: 'Boutique' },
  { id: 'OTHER', label: 'Autre' },
];

/** Catégorie publique proposée pour un métier ; le commerçant peut la changer. */
export function categoryFor(activity: BusinessActivity | undefined): StoreCategory {
  switch (activity) {
    case 'CAFE':
    case 'BAKERY':
      return 'FOOD';
    case 'BARBER':
    case 'BEAUTY_INSTITUTE':
      return 'BEAUTY';
    case 'DRY_CLEANING':
    case 'CAR_WASH':
    case 'GYM':
      return 'SERVICES';
    default:
      return 'OTHER';
  }
}

export interface PublicationForm {
  city: string;
  address: string;
  category: StoreCategory;
}

/** Écran 4 : les seules informations publiques, avec l'accord explicite du commerçant. */
export function parsePublicationForm(value: unknown): PublicationForm | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const city = text(input.city, 80);
  const address = text(input.address, 240);
  const category = storeCategories.find(({ id }) => id === input.category)?.id;
  if (!city || !address || !category || input.consent !== true) return null;
  return { city, address, category };
}

export function joinUrl(origin: string, storeId: string): string {
  return `${origin.replace(/\/+$/u, '')}/join/${encodeURIComponent(storeId)}`;
}

export function whatsappShareUrl(businessName: string, url: string): string {
  const message = `${businessName} a sa carte de fidélité Fideleoo ! Ajoute-la à ton téléphone : ${url}`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** E-mail pré-rempli sur la page d'inscription WorkOS, seulement s'il est plausible. */
export function loginHint(value: string | null): string | undefined {
  const email = value?.trim() ?? '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ? email : undefined;
}
