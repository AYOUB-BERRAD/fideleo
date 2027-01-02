import type { MembershipStatus } from '../memberships/membership';
import type { ProgramMode } from '../loyalty/program';

/**
 * Carte de fidélité Wallet (ADR-014, proposé).
 *
 * Ce module est pur : il décrit le contenu neutre d'une carte et le port des fournisseurs
 * (Google Wallet, Apple Wallet via un intermédiaire). Aucun SDK, aucune clé, aucun appel réseau.
 * La carte n'a aucune valeur monétaire (ADR-003) : elle affiche des points ou des tampons.
 */

export const walletCardProviderKinds = ['GOOGLE_WALLET', 'APPLE_WALLET'] as const;
export type WalletCardProviderKind = (typeof walletCardProviderKinds)[number];

export const walletCardStates = ['ACTIVE', 'INACTIVE'] as const;
export type WalletCardState = (typeof walletCardStates)[number];

export type WalletCardErrorCode = 'WALLET_CARD_INVALID';

export class WalletCardError extends Error {
  constructor(
    readonly code: WalletCardErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WalletCardError';
  }
}

/** Nombre maximal de cases affichées en mode tampons. Au-delà, la carte affiche un compteur. */
export const maximumStampSlots = 20;
/**
 * Nombre maximal de magasins portés par une carte pour la notification de proximité : limite de
 * Google Wallet (`merchantLocations`) et d'Apple Wallet (`locations`).
 */
export const maximumWalletCardLocations = 10;
/** Préfixe versionné des codes de carte, pour pouvoir changer de format sans ambiguïté. */
export const walletCardCodePrefix = 'FDC1';
const walletCardCodePattern = /^FDC1-[A-Z2-7]{26}$/u;
const hexColorPattern = /^#[0-9A-F]{6}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Données lues dans PostgreSQL pour composer une carte. Aucune donnée de contact du Customer. */
/** Position d'un magasin (degrés décimaux WGS 84), pour la notification de proximité. */
export interface WalletCardLocation {
  latitude: number;
  longitude: number;
}

export interface WalletCardSource {
  tenantId: string;
  /** Identifiant de la carte (`wallet_card.id`) : une rotation de code crée une nouvelle carte. */
  walletCardId: string;
  membershipStatus: MembershipStatus;
  /** Carte révoquée ou remplacée : elle reste affichée, mais inactive. */
  cardRevoked: boolean;
  merchantName: string;
  programName: string;
  mode: ProgramMode;
  /** Solde disponible, en unités du programme (jamais négatif sur la carte). */
  availableUnits: bigint;
  /** Coût de la prochaine récompense active accessible, ou null s'il n'y en a pas. */
  nextReward: { name: string; costUnits: bigint } | null;
  /** Prénom affiché, facultatif et choisi par le client. */
  holderDisplayName: string | null;
  brandColor: string;
  logoUrl: string | null;
  /** Version de l'apparence choisie par le commerçant (FID-114), 0 pour celle par défaut. */
  designVersion?: number;
  /**
   * Code opaque imprimé dans le QR de la carte (voir ADR-014). Connu seulement à l'émission :
   * null pour une mise à jour, qui ne touche alors pas au QR déjà enregistré chez le fournisseur.
   */
  cardCode: string | null;
  /**
   * Magasins actifs du commerce dont la position est connue (FID-84). Le fournisseur affiche une
   * notification quand le client passe à proximité ; Fideleo ne lit jamais la position du client.
   */
  storeLocations?: readonly WalletCardLocation[];
  /**
   * Code de retrait à 4 chiffres de la Membership (FID-85, ADR-018 proposé), dit par le client au
   * caissier pour retirer une récompense. Affiché seulement quand une récompense est disponible.
   */
  withdrawalCode?: string | null;
  /**
   * Lien d'avis Google du magasin de la dernière visite (FID-86), lu seulement après une première
   * visite acceptée. Demande neutre (RG-13) : jamais filtrée par la satisfaction, jamais récompensée.
   */
  googleReviewUrl?: string | null;
}

export interface WalletCardStamps {
  filled: number;
  total: number;
}

/** Contenu neutre, traduit ensuite par chaque adaptateur dans le format du fournisseur. */
export interface WalletCardContent {
  /** Identifiant stable côté fournisseur, dérivé de la carte et jamais du Customer. */
  cardId: string;
  tenantId: string;
  state: WalletCardState;
  merchantName: string;
  programName: string;
  mode: ProgramMode;
  balanceLabel: string;
  balanceValue: string;
  stamps: WalletCardStamps | null;
  nextRewardLabel: string | null;
  /** Récompense affichée : son nom seul, ce qu'il reste à gagner et si elle est déjà prête. */
  reward: { name: string; missingUnits: string; missingOne: boolean; ready: boolean } | null;
  holderDisplayName: string | null;
  brandColor: string;
  logoUrl: string | null;
  designVersion: number;
  barcode: { format: 'QR_CODE'; value: string; alternateText: string } | null;
  /** Au plus `maximumWalletCardLocations` positions distinctes, arrondies à 6 décimales. */
  storeLocations: WalletCardLocation[];
  /** Code de retrait, présent seulement si une récompense est disponible maintenant. */
  withdrawalCode: string | null;
  /** Lien d'avis Google neutre, présent seulement sur une carte active (FID-86). */
  reviewLink: { uri: string; label: string } | null;
  /**
   * Traduction arabe des textes de Fideleo (FID-90, ADR-022). Le téléphone réglé en arabe les
   * affiche ; les noms saisis par le commerçant (commerce, récompense) restent tels quels.
   */
  arabic: WalletCardArabicTexts;
  /** Darija en lettres arabes (FID-106, ADR-024), pour un téléphone réglé en arabe (Maroc). */
  darija: WalletCardArabicTexts;
}

export interface WalletCardArabicTexts {
  balanceLabel: string;
  nextRewardLabel: string | null;
  /** Nom de la prochaine récompense, tel que saisi par le commerçant. */
  nextRewardName: string | null;
  reviewLabel: string;
}

/** Textes fixes de la carte, en français, arabe (FID-90) et darija (FID-106). */
export const walletCardLabels = Object.freeze({
  stamps: { fr: 'Carte', ar: 'البطاقة', ary: 'الكارط' },
  rewardReady: { fr: 'Récompense prête', ar: 'المكافأة جاهزة', ary: 'الكادو واجد' },
  missing: { fr: 'Encore', ar: 'المتبقي', ary: 'باقي ليك' },
  nextReward: { fr: 'Prochaine récompense', ar: 'المكافأة القادمة', ary: 'الكادو الجاي' },
  withdrawalCode: { fr: 'Code de retrait', ar: 'رمز الاستلام', ary: 'كود الكادو' },
  noWithdrawal: {
    fr: 'Pas de récompense à retirer',
    ar: 'لا توجد مكافأة للاستلام',
    ary: 'ما كاين حتى كادو دابا',
  },
});

/** Texte du lien d'avis : une invitation, sans promesse ni contrepartie (RG-13). */
export const walletCardReviewLabel = 'Donner votre avis sur Google';
export const walletCardReviewLabelArabic = 'شارك رأيك على Google';
export const walletCardReviewLabelDarija = 'عطينا رأيك على Google';

function invalid(message: string): never {
  throw new WalletCardError('WALLET_CARD_INVALID', message);
}

function text(value: string, field: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max || /\p{Cc}/u.test(trimmed))
    invalid(`${field} must be 1 to ${max} printable characters.`);
  return trimmed;
}

export function isWalletCardCode(value: string): boolean {
  return walletCardCodePattern.test(value);
}

/**
 * Encode 16 octets aléatoires (fournis par l'appelant) en code de carte lisible en caisse.
 * Base32 RFC 4648 sans remplissage : 26 caractères, sans 0/1/8/9 ambigus.
 */
export function encodeWalletCardCode(randomBytes: Uint8Array): string {
  if (randomBytes.length !== 16) invalid('A card code needs exactly 16 random bytes.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of randomBytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return `${walletCardCodePrefix}-${output}`;
}

/** Identifiant fournisseur stable : un objet Wallet par carte émise (rotation = nouvel objet). */
export function walletCardId(cardId: string): string {
  if (!uuidPattern.test(cardId)) invalid('walletCardId must be a UUID.');
  return `card-${cardId.toLowerCase()}`;
}

function roundCoordinate(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Positions valides, arrondies (~10 cm), sans doublon, dans la limite des fournisseurs. */
export function normalizeWalletCardLocations(
  locations: readonly WalletCardLocation[],
): WalletCardLocation[] {
  const result: WalletCardLocation[] = [];
  const seen = new Set<string>();
  for (const location of locations) {
    const { latitude, longitude } = location;
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    )
      invalid('storeLocations must hold valid WGS 84 coordinates.');
    const rounded = { latitude: roundCoordinate(latitude), longitude: roundCoordinate(longitude) };
    const key = `${rounded.latitude},${rounded.longitude}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(rounded);
    if (result.length === maximumWalletCardLocations) break;
  }
  return result;
}

function formatUnits(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ' ');
}

export function buildWalletCardContent(source: WalletCardSource): WalletCardContent {
  if (!uuidPattern.test(source.tenantId)) invalid('tenantId must be a UUID.');
  if (!hexColorPattern.test(source.brandColor.toUpperCase()))
    invalid('brandColor must be a #RRGGBB color.');
  if (source.cardCode !== null && !isWalletCardCode(source.cardCode))
    invalid('cardCode has an unsupported format.');
  if (source.logoUrl !== null && !/^https:\/\/[^\s]+$/u.test(source.logoUrl))
    invalid('logoUrl must be an https URL.');
  if (source.nextReward !== null && source.nextReward.costUnits <= 0n)
    invalid('nextReward cost must be positive.');
  const reviewUrl = source.googleReviewUrl ?? null;
  if (reviewUrl !== null && (!/^https:\/\/[^\s]+$/u.test(reviewUrl) || reviewUrl.length > 500))
    invalid('googleReviewUrl must be an https URL of at most 500 characters.');

  const available = source.availableUnits > 0n ? source.availableUnits : 0n;
  const reward = source.nextReward;
  const stamps =
    source.mode === 'VISITS' && reward !== null && reward.costUnits <= BigInt(maximumStampSlots)
      ? {
          total: Number(reward.costUnits),
          filled: Number(available < reward.costUnits ? available : reward.costUnits),
        }
      : null;

  const withdrawalCode = source.withdrawalCode ?? null;
  if (withdrawalCode !== null && !/^[0-9]{4}$/u.test(withdrawalCode))
    invalid('withdrawalCode must be 4 digits.');
  let rewardAvailable = false;
  let nextRewardLabel: string | null = null;
  let nextRewardLabelArabic: string | null = null;
  let nextRewardLabelDarija: string | null = null;
  let rewardName: string | null = null;
  if (reward !== null) {
    rewardName = text(reward.name, 'nextReward.name', 120);
    const missing = reward.costUnits - available;
    rewardAvailable = missing <= 0n;
    nextRewardLabel =
      missing <= 0n
        ? `${rewardName} : disponible`
        : `${rewardName} : encore ${formatUnits(missing)} ${
            source.mode === 'VISITS'
              ? missing === 1n
                ? 'tampon'
                : 'tampons'
              : missing === 1n
                ? 'point'
                : 'points'
          }`;
    // Sans accord de nombre en arabe : « الطوابع المتبقية: 3 » se lit juste pour tout nombre.
    nextRewardLabelArabic =
      missing <= 0n
        ? `${rewardName}: متاحة`
        : `${rewardName} · ${
            source.mode === 'VISITS' ? 'الطوابع المتبقية' : 'النقاط المتبقية'
          }: ${formatUnits(missing)}`;
    nextRewardLabelDarija =
      missing <= 0n
        ? `${rewardName}: واجد`
        : `${rewardName} · ${
            source.mode === 'VISITS' ? 'الطوابع اللي باقيين' : 'النقط اللي باقيين'
          }: ${formatUnits(missing)}`;
  }

  return {
    cardId: walletCardId(source.walletCardId),
    tenantId: source.tenantId.toLowerCase(),
    state: source.membershipStatus === 'ACTIVE' && !source.cardRevoked ? 'ACTIVE' : 'INACTIVE',
    merchantName: text(source.merchantName, 'merchantName', 120),
    programName: text(source.programName, 'programName', 120),
    mode: source.mode,
    balanceLabel: source.mode === 'VISITS' ? 'Tampons' : 'Points',
    balanceValue: formatUnits(available),
    stamps,
    nextRewardLabel,
    reward:
      reward === null || rewardName === null
        ? null
        : {
            name: rewardName,
            missingUnits: formatUnits(rewardAvailable ? 0n : reward.costUnits - available),
            missingOne: reward.costUnits - available === 1n,
            ready: rewardAvailable,
          },
    holderDisplayName:
      source.holderDisplayName === null
        ? null
        : text(source.holderDisplayName, 'holderDisplayName', 40),
    brandColor: source.brandColor.toUpperCase(),
    logoUrl: source.logoUrl,
    designVersion: source.designVersion ?? 0,
    barcode:
      source.cardCode === null
        ? null
        : {
            format: 'QR_CODE',
            value: source.cardCode,
            // Texte sous le QR : le code complet, pour une saisie de secours en caisse.
            alternateText: source.cardCode,
          },
    storeLocations: normalizeWalletCardLocations(source.storeLocations ?? []),
    withdrawalCode: rewardAvailable && source.membershipStatus === 'ACTIVE' ? withdrawalCode : null,
    reviewLink:
      reviewUrl !== null && source.membershipStatus === 'ACTIVE' && !source.cardRevoked
        ? { uri: reviewUrl, label: walletCardReviewLabel }
        : null,
    arabic: {
      balanceLabel: source.mode === 'VISITS' ? 'الطوابع' : 'النقاط',
      nextRewardLabel: nextRewardLabelArabic,
      nextRewardName: rewardName,
      reviewLabel: walletCardReviewLabelArabic,
    },
    darija: {
      balanceLabel: source.mode === 'VISITS' ? 'الطوابع' : 'النقط',
      nextRewardLabel: nextRewardLabelDarija,
      nextRewardName: rewardName,
      reviewLabel: walletCardReviewLabelDarija,
    },
  };
}

/** Commande vers un fournisseur : contenu de carte uniquement, jamais d'e-mail ni de téléphone. */
export interface WalletCardCommand {
  content: WalletCardContent;
  /**
   * Révision monotone de la carte. Un fournisseur refuse une révision plus ancienne que la
   * dernière qu'il a vue ; l'ordre entre processus est garanti par PostgreSQL (ADR-014 §6).
   */
  revision: bigint;
}

export type WalletCardUpsertResult =
  | { outcome: 'APPLIED'; providerReference: string }
  | { outcome: 'REJECTED'; retryable: boolean; code: string }
  | { outcome: 'UNKNOWN'; code: string };

/** Message au dos de la carte, avec notification (relances FID-88). */
export interface WalletCardNotifyCommand {
  content: WalletCardContent;
  message: {
    /** Identifiant stable du message : un renvoi ne crée pas de doublon chez le fournisseur. */
    id: string;
    header: string;
    body: string;
    /** Version arabe, affichée par un téléphone réglé en arabe (FID-90). */
    arabic?: { header: string; body: string };
    /** Version darija, pour un téléphone réglé en arabe (Maroc) (FID-106). */
    darija?: { header: string; body: string };
    displayFrom: Date;
    displayUntil: Date;
  };
}

export type WalletCardSaveLinkResult =
  | { outcome: 'READY'; url: string }
  | { outcome: 'REJECTED'; code: string };

/** Port d'un fournisseur de cartes Wallet. */
export interface WalletCardProvider {
  readonly kind: WalletCardProviderKind;
  /** Lien « Ajouter à Wallet » donné au client après son adhésion. */
  saveLink(command: WalletCardCommand): Promise<WalletCardSaveLinkResult>;
  /** Crée ou met à jour la carte déjà enregistrée (solde, tampons, état). */
  upsert(command: WalletCardCommand): Promise<WalletCardUpsertResult>;
  /** Ajoute un message au dos de la carte et notifie le client (FID-88). */
  notify(command: WalletCardNotifyCommand): Promise<WalletCardUpsertResult>;
}

/** Valeur par défaut à l'exécution : refuse tout tant qu'aucun fournisseur n'est activé. */
export class DisabledWalletCardProvider implements WalletCardProvider {
  constructor(readonly kind: WalletCardProviderKind) {}

  async saveLink(_command: WalletCardCommand): Promise<WalletCardSaveLinkResult> {
    void _command;
    return { outcome: 'REJECTED', code: 'WALLET_PROVIDER_NOT_CONFIGURED' };
  }

  async upsert(_command: WalletCardCommand): Promise<WalletCardUpsertResult> {
    void _command;
    return { outcome: 'REJECTED', retryable: false, code: 'WALLET_PROVIDER_NOT_CONFIGURED' };
  }

  async notify(_command: WalletCardNotifyCommand): Promise<WalletCardUpsertResult> {
    void _command;
    return { outcome: 'REJECTED', retryable: false, code: 'WALLET_PROVIDER_NOT_CONFIGURED' };
  }
}

/** Fournisseur déterministe, en mémoire et sans réseau, réservé aux tests. */
export class WalletCardProviderSimulator implements WalletCardProvider {
  private readonly cards = new Map<string, { revision: bigint; content: WalletCardContent }>();
  private readonly messages = new Map<string, WalletCardNotifyCommand['message'][]>();

  constructor(readonly kind: WalletCardProviderKind = 'GOOGLE_WALLET') {}

  async saveLink(command: WalletCardCommand): Promise<WalletCardSaveLinkResult> {
    await this.upsert(command);
    return { outcome: 'READY', url: `https://wallet.invalid/save/${command.content.cardId}` };
  }

  async upsert(command: WalletCardCommand): Promise<WalletCardUpsertResult> {
    const current = this.cards.get(command.content.cardId);
    if (!current || current.revision < command.revision)
      this.cards.set(command.content.cardId, {
        revision: command.revision,
        content: command.content,
      });
    return { outcome: 'APPLIED', providerReference: `sim:${command.content.cardId}` };
  }

  async notify(command: WalletCardNotifyCommand): Promise<WalletCardUpsertResult> {
    const sent = this.messages.get(command.content.cardId) ?? [];
    if (!sent.some((message) => message.id === command.message.id))
      sent.push({ ...command.message });
    this.messages.set(command.content.cardId, sent);
    return { outcome: 'APPLIED', providerReference: `sim:${command.content.cardId}` };
  }

  sentMessages(cardId: string): WalletCardNotifyCommand['message'][] {
    return [...(this.messages.get(cardId) ?? [])];
  }

  card(cardId: string): WalletCardContent | undefined {
    return this.cards.get(cardId)?.content;
  }
}

export type WalletCardAccessErrorCode =
  | 'WALLET_CARD_CODE_INVALID'
  | 'WALLET_CARD_SCOPE_INVALID'
  | 'WALLET_CARD_MEMBERSHIP_INACTIVE';

/** Erreurs d'accès à la carte (émission, révocation, lecture en caisse). */
export class WalletCardAccessError extends Error {
  constructor(
    readonly code: WalletCardAccessErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WalletCardAccessError';
  }
}

export interface IssuedWalletCardRecord {
  tenantId: string;
  revision: bigint;
}

/** Lecture d'un code de carte en caisse : identifie la Membership, sans aucun droit de remise. */
export interface WalletCardResolution {
  resolutionId: string;
  membershipId: string;
  membershipStatus: MembershipStatus;
  expiresAt: Date;
}

export interface ActiveWalletCardRecord extends IssuedWalletCardRecord {
  id: string;
  codeHash: string;
  issuedAt: Date;
}

export interface WalletCardRepository {
  issue(input: {
    id: string;
    customerId: string;
    membershipId: string;
    codeHash: string;
    issuedAt: Date;
  }): Promise<IssuedWalletCardRecord>;
  /** Carte active de la Membership du Customer, ou null s'il n'en a pas (ADR-014 §10). */
  findActive(input: {
    customerId: string;
    membershipId: string;
  }): Promise<ActiveWalletCardRecord | null>;
  revoke(input: { customerId: string; membershipId: string; revokedAt: Date }): Promise<number>;
  resolve(input: {
    codeHash: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
    resolutionId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<WalletCardResolution | null>;
  /** État affichable d'une carte (sans code), lu après autorisation. Null si absente. */
  loadSource(input: {
    tenantId: string;
    walletCardId: string;
    now: Date;
  }): Promise<WalletCardSource | null>;
  /**
   * Inscrit la carte du Customer chez un fournisseur. Avec `startSynced`, la carte part
   * synchronisée : à appeler AVANT de lire l'état mis dans le lien « Ajouter à Wallet », pour que
   * tout changement ultérieur soit marqué et envoyé.
   */
  registerSync(input: {
    customerId: string;
    walletCardId: string;
    provider: WalletCardProviderKind;
    registeredAt: Date;
    startSynced: boolean;
  }): Promise<void>;
}
