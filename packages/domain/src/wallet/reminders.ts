import type { WalletCardContent, WalletCardProviderKind } from './loyalty-card';

/**
 * Relances automatiques sur la carte Wallet (FID-88, lot A2, ADR-020).
 *
 * Un message s'affiche au dos de la carte et déclenche une notification sur le téléphone du
 * client. Fideleo n'envoie que trois messages de service, jamais une offre :
 *
 * - WELCOME : la carte vient d'être ajoutée ;
 * - REWARD_READY : une récompense est disponible (une fois par cycle de retrait) ;
 * - WINBACK : aucune visite acceptée depuis X jours (une fois par absence) ;
 * - BIRTHDAY : le jour de l'anniversaire, seulement avec la date et le consentement Wallet du
 *   client (étape 2).
 *
 * PostgreSQL décide ce qui est dû (avec une clé de dédoublonnage) ; ce module décide, au moment
 * de l'envoi, si le message part encore et compose son texte.
 */

export const walletReminderKinds = ['WELCOME', 'REWARD_READY', 'WINBACK', 'BIRTHDAY'] as const;
export type WalletReminderKind = (typeof walletReminderKinds)[number];

/**
 * Tout ce que le worker envoie : les relances automatiques et le message écrit par le commerçant
 * (FID-89, lot A4, ADR-021), qui passe par les mêmes plafonds par carte.
 */
export type WalletMessageKind = WalletReminderKind | 'MERCHANT';

export interface WalletReminderSettings {
  welcomeEnabled: boolean;
  rewardReadyEnabled: boolean;
  winbackEnabled: boolean;
  /** Jours sans visite acceptée avant la relance « client absent ». */
  winbackDays: number;
  birthdayEnabled: boolean;
}

export const minimumWinbackDays = 14;
export const maximumWinbackDays = 180;

/** Réglages appliqués tant que le commerçant n'a rien changé. */
export const defaultWalletReminderSettings: Readonly<WalletReminderSettings> = Object.freeze({
  welcomeEnabled: true,
  rewardReadyEnabled: true,
  winbackEnabled: true,
  winbackDays: 30,
  birthdayEnabled: true,
});

/** Au plus une relance automatique par carte et par 24 h (Google en autorise 3). */
export const walletReminderMinimumGapMs = 24 * 60 * 60 * 1000;

/** Au plus 3 relances par carte sur 7 jours glissants (RG-12). */
export const maximumWalletRemindersPerWeek = 3;

/** Plage silencieuse locale (RG-12) : aucune notification de 21 h à 9 h. */
export const walletReminderQuietHours = Object.freeze({ from: 21, to: 9 });

function localHour(at: Date, timezone: string): number {
  let zone = timezone;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
  } catch {
    zone = 'Africa/Casablanca';
  }
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return Number(hour);
}

function inQuietHours(at: Date, timezone: string): boolean {
  const hour = localHour(at, timezone);
  return hour >= walletReminderQuietHours.from || hour < walletReminderQuietHours.to;
}

/** Premier quart d'heure après la plage silencieuse (au plus 13 h plus tard). */
function endOfQuietHours(at: Date, timezone: string): Date {
  const step = 15 * 60 * 1000;
  let candidate = new Date(Math.floor(at.getTime() / step) * step + step);
  for (let index = 0; index < 13 * 4 && inQuietHours(candidate, timezone); index++)
    candidate = new Date(candidate.getTime() + step);
  return candidate;
}

/** Une relance qui n'a pas pu partir dans la semaine n'a plus de sens : elle est abandonnée. */
export const walletReminderLifetimeMs = 7 * 24 * 60 * 60 * 1000;

/** Un message d'anniversaire part le jour même ou pas du tout. */
export const walletBirthdayReminderLifetimeMs = 20 * 60 * 60 * 1000;

/** Un message du commerçant (offre du jour, événement) est abandonné après 48 h. */
export const walletMerchantMessageLifetimeMs = 48 * 60 * 60 * 1000;

/** Au plus un message du commerçant tous les 7 jours (plafond du commerce, ADR-021). */
export const walletMerchantMessageIntervalMs = 7 * 24 * 60 * 60 * 1000;

/** Durée d'affichage du message au dos de la carte. */
export const walletReminderDisplayMs = 7 * 24 * 60 * 60 * 1000;

export const maximumWalletReminderAttempts = 8;

export type WalletReminderErrorCode = 'WALLET_REMINDERS_INVALID' | 'WALLET_MESSAGE_INVALID';

export class WalletReminderError extends Error {
  constructor(
    readonly code: WalletReminderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WalletReminderError';
  }
}

export function normalizeWalletReminderSettings(
  value: WalletReminderSettings,
): WalletReminderSettings {
  for (const field of [
    'welcomeEnabled',
    'rewardReadyEnabled',
    'winbackEnabled',
    'birthdayEnabled',
  ] as const)
    if (typeof value[field] !== 'boolean')
      throw new WalletReminderError('WALLET_REMINDERS_INVALID', `${field} must be a boolean.`);
  if (
    !Number.isInteger(value.winbackDays) ||
    value.winbackDays < minimumWinbackDays ||
    value.winbackDays > maximumWinbackDays
  )
    throw new WalletReminderError(
      'WALLET_REMINDERS_INVALID',
      `winbackDays must be an integer from ${minimumWinbackDays} to ${maximumWinbackDays}.`,
    );
  return {
    welcomeEnabled: value.welcomeEnabled,
    rewardReadyEnabled: value.rewardReadyEnabled,
    winbackEnabled: value.winbackEnabled,
    winbackDays: value.winbackDays,
    birthdayEnabled: value.birthdayEnabled,
  };
}

export function walletReminderEnabled(
  kind: WalletReminderKind,
  settings: WalletReminderSettings,
): boolean {
  if (kind === 'WELCOME') return settings.welcomeEnabled;
  if (kind === 'REWARD_READY') return settings.rewardReadyEnabled;
  if (kind === 'BIRTHDAY') return settings.birthdayEnabled;
  return settings.winbackEnabled;
}

export interface WalletReminderMessage {
  header: string;
  body: string;
  /**
   * Version arabe (FID-90, ADR-022), affichée par un téléphone réglé en arabe. Absente pour le
   * message du commerçant, envoyé tel qu'il l'a écrit.
   */
  arabic?: { header: string; body: string };
  /** Version darija (FID-106, ADR-024), pour un téléphone réglé en arabe (Maroc). */
  darija?: { header: string; body: string };
}

const maximumHeaderLength = 60;
const maximumBodyLength = 200;

function shorten(value: string, max: number): string {
  const characters = [...value];
  return characters.length <= max ? value : `${characters.slice(0, max - 1).join('')}…`;
}

function units(content: WalletCardContent): string {
  if (content.stamps) return `${content.stamps.filled}/${content.stamps.total} tampons`;
  const plural = content.balanceValue === '0' || content.balanceValue === '1' ? '' : 's';
  return content.mode === 'VISITS'
    ? `${content.balanceValue} tampon${plural}`
    : `${content.balanceValue} point${plural}`;
}

function unitsArabic(content: WalletCardContent): string {
  if (content.stamps) return `الطوابع: ${content.stamps.filled}/${content.stamps.total}`;
  return `${content.arabic.balanceLabel}: ${content.balanceValue}`;
}

function arabicReminder(
  kind: WalletReminderKind,
  content: WalletCardContent,
): { header: string; body: string } {
  const merchant = content.merchantName;
  if (kind === 'WELCOME')
    return {
      header: `مرحبًا بك في ${merchant}`,
      body: `بطاقتك جاهزة. أظهرها في كل زيارة لجمع ${
        content.mode === 'VISITS' ? 'الطوابع' : 'النقاط'
      }.`,
    };
  if (kind === 'REWARD_READY')
    return {
      header: 'مكافأتك جاهزة',
      body: `${content.arabic.nextRewardName ?? 'مكافأتك'} في انتظارك لدى ${merchant}. قدّم رمز الاستلام عند الصندوق.`,
    };
  if (kind === 'BIRTHDAY')
    return {
      header: 'عيد ميلاد سعيد!',
      body: `يتمنى لك فريق ${merchant} عيد ميلاد سعيدًا.`,
    };
  return {
    header: `${merchant} في انتظارك`,
    body: `مرّ وقت على زيارتك الأخيرة! بطاقتك في انتظارك (${unitsArabic(content)}).`,
  };
}

function darijaReminder(
  kind: WalletReminderKind,
  content: WalletCardContent,
): { header: string; body: string } {
  const merchant = content.merchantName;
  if (kind === 'WELCOME')
    return {
      header: `مرحبا بيك عند ${merchant}`,
      body: `الكارط ديالك واجدة. ورّيها كل مرة تجي باش تجمع ${
        content.mode === 'VISITS' ? 'الطوابع' : 'النقط'
      }.`,
    };
  if (kind === 'REWARD_READY')
    return {
      header: 'الكادو ديالك واجد',
      body: `${content.darija.nextRewardName ?? 'الكادو ديالك'} كيتسناك عند ${merchant}. عطي كود الكادو فلاكيس.`,
    };
  if (kind === 'BIRTHDAY')
    return {
      header: 'عيد ميلاد سعيد!',
      body: `الفرقة ديال ${merchant} كاملة كتمنى ليك عيد ميلاد سعيد.`,
    };
  const balance = content.stamps
    ? `${content.stamps.filled}/${content.stamps.total}`
    : content.balanceValue;
  return {
    header: `توحشناك عند ${merchant}`,
    body: `هادي مدة ما جيتي! الكارط ديالك كتسناك (${content.darija.balanceLabel}: ${balance}).`,
  };
}

/**
 * Textes par défaut (validés par ayoub le 17/12). Neutres : aucune offre, aucune
 * promesse ; ils ne parlent que de la carte du client.
 */
export function renderWalletReminder(
  kind: WalletReminderKind,
  content: WalletCardContent,
): WalletReminderMessage {
  const merchant = content.merchantName;
  let message: WalletReminderMessage;
  if (kind === 'WELCOME') {
    message = {
      header: `Bienvenue chez ${merchant}`,
      body: `Votre carte est prête. Montrez-la à chaque passage pour cumuler vos ${
        content.mode === 'VISITS' ? 'tampons' : 'points'
      }.`,
    };
  } else if (kind === 'REWARD_READY') {
    const reward = content.nextRewardLabel?.replace(/ : disponible$/u, '') ?? 'Votre récompense';
    message = {
      header: 'Votre récompense est prête',
      body: `${reward} vous attend chez ${merchant}. Donnez votre code de retrait au comptoir.`,
    };
  } else if (kind === 'BIRTHDAY') {
    message = {
      header: 'Joyeux anniversaire !',
      body: `Toute l’équipe de ${merchant} vous souhaite un très joyeux anniversaire.`,
    };
  } else {
    message = {
      header: `${merchant} pense à vous`,
      body: `Cela fait un moment ! Votre carte vous attend avec ${units(content)}.`,
    };
  }
  const arabic = arabicReminder(kind, content);
  const darija = darijaReminder(kind, content);
  return {
    header: shorten(message.header, maximumHeaderLength),
    body: shorten(message.body, maximumBodyLength),
    arabic: {
      header: shorten(arabic.header, maximumHeaderLength),
      body: shorten(arabic.body, maximumBodyLength),
    },
    darija: {
      header: shorten(darija.header, maximumHeaderLength),
      body: shorten(darija.body, maximumBodyLength),
    },
  };
}

/** Relance réservée par le worker, avec ce qu'il faut pour décider de l'envoi. */
export interface ClaimedWalletReminder {
  id: string;
  tenantId: string;
  walletCardId: string;
  provider: WalletCardProviderKind;
  attemptCount: number;
  createdAt: Date;
  settings: WalletReminderSettings;
  /** Dernière relance envoyée sur cette carte, toutes sortes confondues. */
  lastSentAt: Date | null;
  /** Relances envoyées sur cette carte pendant les 7 derniers jours. */
  sentLast7Days: number;
  /** Dernière visite acceptée de la Membership (relance « client absent »). */
  lastVisitAt: Date | null;
  /** Fuseau du commerce, pour la plage silencieuse. */
  timezone: string;
  kind: WalletMessageKind;
  /** Consentement Wallet du client en vigueur (anniversaire, message du commerçant). */
  walletConsent: boolean;
  /** Texte écrit par le commerçant (kind MERCHANT seulement). */
  merchantMessage: WalletReminderMessage | null;
}

export type WalletReminderDecision =
  | { action: 'SEND' }
  | {
      action: 'DEFER';
      until: Date;
      code:
        | 'WALLET_REMINDER_RECENTLY_SENT'
        | 'WALLET_REMINDER_WEEKLY_CAP'
        | 'WALLET_REMINDER_QUIET_HOURS';
    }
  | {
      action: 'SKIP';
      code:
        | 'WALLET_REMINDER_DISABLED'
        | 'WALLET_REMINDER_EXPIRED'
        | 'WALLET_CARD_INACTIVE'
        | 'WALLET_REWARD_NOT_AVAILABLE'
        | 'WALLET_CUSTOMER_CAME_BACK'
        | 'WALLET_CONSENT_MISSING'
        | 'WALLET_MESSAGE_MISSING';
    };

/** Décision prise juste avant l'envoi, sur l'état relu de la carte. */
export function decideWalletReminder(input: {
  reminder: ClaimedWalletReminder;
  content: WalletCardContent;
  now: Date;
}): WalletReminderDecision {
  const { reminder, content, now } = input;
  // Le message du commerçant est un envoi explicite : aucun réglage de relance ne le coupe.
  if (reminder.kind !== 'MERCHANT' && !walletReminderEnabled(reminder.kind, reminder.settings))
    return { action: 'SKIP', code: 'WALLET_REMINDER_DISABLED' };
  const lifetime =
    reminder.kind === 'BIRTHDAY'
      ? walletBirthdayReminderLifetimeMs
      : reminder.kind === 'MERCHANT'
        ? walletMerchantMessageLifetimeMs
        : walletReminderLifetimeMs;
  if (now.getTime() - reminder.createdAt.getTime() > lifetime)
    return { action: 'SKIP', code: 'WALLET_REMINDER_EXPIRED' };
  if ((reminder.kind === 'BIRTHDAY' || reminder.kind === 'MERCHANT') && !reminder.walletConsent)
    return { action: 'SKIP', code: 'WALLET_CONSENT_MISSING' };
  if (reminder.kind === 'MERCHANT' && reminder.merchantMessage === null)
    return { action: 'SKIP', code: 'WALLET_MESSAGE_MISSING' };
  if (content.state !== 'ACTIVE') return { action: 'SKIP', code: 'WALLET_CARD_INACTIVE' };
  if (reminder.kind === 'REWARD_READY' && content.withdrawalCode === null)
    return { action: 'SKIP', code: 'WALLET_REWARD_NOT_AVAILABLE' };
  if (
    reminder.kind === 'WINBACK' &&
    (reminder.lastVisitAt === null ||
      now.getTime() - reminder.lastVisitAt.getTime() <
        reminder.settings.winbackDays * 24 * 60 * 60 * 1000)
  )
    return { action: 'SKIP', code: 'WALLET_CUSTOMER_CAME_BACK' };
  if (
    reminder.lastSentAt !== null &&
    now.getTime() - reminder.lastSentAt.getTime() < walletReminderMinimumGapMs
  )
    return {
      action: 'DEFER',
      until: new Date(reminder.lastSentAt.getTime() + walletReminderMinimumGapMs),
      code: 'WALLET_REMINDER_RECENTLY_SENT',
    };
  if (reminder.sentLast7Days >= maximumWalletRemindersPerWeek)
    return {
      action: 'DEFER',
      until: new Date(now.getTime() + walletReminderMinimumGapMs),
      code: 'WALLET_REMINDER_WEEKLY_CAP',
    };
  if (inQuietHours(now, reminder.timezone))
    return {
      action: 'DEFER',
      until: endOfQuietHours(now, reminder.timezone),
      code: 'WALLET_REMINDER_QUIET_HOURS',
    };
  return { action: 'SEND' };
}

export type WalletReminderCompletion =
  | { outcome: 'SENT' }
  | { outcome: 'RETRY'; code: string; retryAt: Date }
  | { outcome: 'SKIPPED'; code: string }
  | { outcome: 'FAILED'; code: string };

export interface WalletReminderRepository {
  /** Crée les relances « client absent » dues (idempotent), au plus `limit`. */
  enqueueWinbacks(input: { now: Date; limit: number }): Promise<number>;
  /** Crée les relances d'anniversaire du jour local (idempotent), au plus `limit`. */
  enqueueBirthdays(input: { now: Date; limit: number }): Promise<number>;
  /** Demande la relance « récompense prête » du cycle de retrait en cours (idempotent). */
  enqueueRewardReady(input: {
    walletCardId: string;
    provider: WalletCardProviderKind;
    now: Date;
  }): Promise<void>;
  claimDue(input: {
    owner: string;
    now: Date;
    leaseMs: number;
    limit: number;
  }): Promise<ClaimedWalletReminder[]>;
  /** Contenu actuel de la carte (sans code), ou null si elle n'existe plus. */
  loadContent(reminder: ClaimedWalletReminder, now: Date): Promise<WalletCardContent | null>;
  complete(input: {
    reminder: ClaimedWalletReminder;
    owner: string;
    now: Date;
    completion: WalletReminderCompletion;
  }): Promise<void>;
}

/** Délai entre essais : 5 min, 10 min, 20 min… jusqu'à 6 h. */
export function walletReminderRetryDelayMs(attemptCount: number): number {
  const exponent = Math.max(0, Math.min(attemptCount, 20));
  return Math.min(5 * 60_000 * 2 ** exponent, 6 * 60 * 60 * 1000);
}

/** Relances envoyées par sorte, sur une période (écran du commerçant). */
export interface WalletReminderCounts {
  welcome: number;
  rewardReady: number;
  winback: number;
  birthday: number;
}

export interface WalletReminderOverview {
  /** Nom du commerce, pour l'aperçu des textes. */
  merchantName: string;
  settings: WalletReminderSettings;
  sentLast30Days: WalletReminderCounts;
}

export interface WalletReminderSettingsRepository {
  overview(tenantId: string, now: Date): Promise<WalletReminderOverview>;
  save(input: {
    tenantId: string;
    settings: WalletReminderSettings;
    staffMembershipId: string | null;
    now: Date;
  }): Promise<void>;
}

/** Date d'anniversaire (jour et mois seulement), donnée par le client avec son consentement. */
export interface Birthday {
  month: number;
  day: number;
}

const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function normalizeBirthday(value: Birthday): Birthday {
  if (
    !Number.isInteger(value.month) ||
    value.month < 1 ||
    value.month > 12 ||
    !Number.isInteger(value.day) ||
    value.day < 1 ||
    value.day > daysInMonth[value.month - 1]!
  )
    throw new WalletReminderError('WALLET_REMINDERS_INVALID', 'Birthday is not a valid day.');
  return { month: value.month, day: value.day };
}

/** Message écrit par le commerçant (FID-89) : titre et texte courts, sans mise en forme. */
export const walletMerchantMessageLimits = Object.freeze({ header: 40, body: 200 });

/** Nettoie et vérifie le message du commerçant ; lève WALLET_MESSAGE_INVALID sinon. */
export function normalizeWalletMerchantMessage(value: {
  header: string;
  body: string;
}): WalletReminderMessage {
  const clean = (text: string) => text.replace(/\s+/gu, ' ').trim();
  const header = clean(value.header);
  const body = clean(value.body);
  // Les retours à la ligne et tabulations deviennent des espaces ; les autres caractères de
  // contrôle sont refusés.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value.header + value.body))
    throw new WalletReminderError('WALLET_MESSAGE_INVALID', 'Control characters are not allowed.');
  const headerLength = [...header].length;
  const bodyLength = [...body].length;
  if (headerLength < 1 || headerLength > walletMerchantMessageLimits.header)
    throw new WalletReminderError(
      'WALLET_MESSAGE_INVALID',
      `The title must have 1 to ${walletMerchantMessageLimits.header} characters.`,
    );
  if (bodyLength < 1 || bodyLength > walletMerchantMessageLimits.body)
    throw new WalletReminderError(
      'WALLET_MESSAGE_INVALID',
      `The text must have 1 to ${walletMerchantMessageLimits.body} characters.`,
    );
  return { header, body };
}

/** Date à partir de laquelle le commerce peut envoyer son prochain message. */
export function nextWalletMerchantMessageAt(lastSentAt: Date | null, now: Date): Date | null {
  if (lastSentAt === null) return null;
  const next = new Date(lastSentAt.getTime() + walletMerchantMessageIntervalMs);
  return next > now ? next : null;
}

export interface WalletMerchantMessageSummary {
  id: string;
  header: string;
  body: string;
  createdAt: Date;
  /** Cartes visées au moment de l'envoi. */
  recipients: number;
  /** Cartes qui ont effectivement reçu le message. */
  delivered: number;
}

export interface WalletMerchantMessagesOverview {
  merchantName: string;
  /** Cartes Google actives avec le consentement WALLET, qui recevraient un message maintenant. */
  audience: number;
  /** null si un message peut partir maintenant. */
  nextAllowedAt: Date | null;
  recent: WalletMerchantMessageSummary[];
}

export type SendWalletMerchantMessageResult =
  | { status: 'SENT'; recipients: number }
  | { status: 'TOO_SOON' }
  /** Aucun client n'a donné son consentement WALLET : rien n'est envoyé ni compté. */
  | { status: 'NO_AUDIENCE' };

export interface WalletMerchantMessageRepository {
  overview(tenantId: string, now: Date): Promise<WalletMerchantMessagesOverview>;
  send(input: {
    tenantId: string;
    id: string;
    message: WalletReminderMessage;
    staffMembershipId: string;
    now: Date;
  }): Promise<SendWalletMerchantMessageResult>;
}

/** Texte envoyé pour une relance réservée : celui du commerçant, ou le texte par défaut. */
export function walletMessageFor(
  reminder: Pick<ClaimedWalletReminder, 'kind' | 'merchantMessage'>,
  content: WalletCardContent,
): WalletReminderMessage {
  if (reminder.kind === 'MERCHANT') {
    if (!reminder.merchantMessage)
      throw new WalletReminderError('WALLET_MESSAGE_INVALID', 'The merchant message is missing.');
    return reminder.merchantMessage;
  }
  return renderWalletReminder(reminder.kind, content);
}
