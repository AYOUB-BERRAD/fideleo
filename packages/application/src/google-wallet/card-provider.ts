import { createSign } from 'node:crypto';
import {
  type WalletCardCommand,
  type WalletCardContent,
  type WalletCardNotifyCommand,
  type WalletCardProvider,
  type WalletCardSaveLinkResult,
  type WalletCardUpsertResult,
} from '@fideleo/domain';
import { walletCardBalance, walletCardImages, walletCardSlots } from '../wallet-card-layout';

/**
 * Texte français par défaut, avec sa traduction arabe (FID-90, ADR-022) : Google affiche celle
 * qui correspond à la langue du téléphone. La darija (FID-106, ADR-024) part sous `ar-MA`, arabe
 * du Maroc : les téléphones ne proposent pas toujours la darija comme langue. Les autres réglages
 * arabes gardent l'arabe standard.
 */
function localized(
  french: string,
  arabic: string | null | undefined,
  darija: string | null | undefined,
): Record<string, unknown> {
  const translatedValues = [
    ...(arabic ? [{ language: 'ar', value: arabic }] : []),
    ...(darija ? [{ language: 'ar-MA', value: darija }] : []),
  ];
  return {
    defaultValue: { language: 'fr', value: french },
    ...(translatedValues.length > 0 ? { translatedValues } : {}),
  };
}

function front(fieldPath: string) {
  return { firstValue: { fields: [{ fieldPath }] } };
}

function localizedLabel({ fr, ar, ary }: { fr: string; ar: string; ary: string }) {
  return localized(fr, ar, ary);
}

/**
 * Adaptateur Google Wallet (ADR-014, proposé), hors ligne.
 *
 * - `saveLink` signe localement le JWT « Ajouter à Google Wallet » (RS256, clé du compte de
 *   service) : aucun appel réseau.
 * - `upsert` passe par un transport injecté. Aucun transport réel n'est branché dans le worker
 *   tant que l'activation n'est pas décidée ; le runtime garde DisabledWalletCardProvider.
 */

export interface GoogleWalletConfig {
  issuerId: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
  /** Domaines autorisés à afficher le bouton (pages /join). */
  origins: readonly string[];
  /** Logo utilisé quand le commerce n'en a pas : `programLogo` est obligatoire chez Google. */
  defaultLogoUrl: string;
  /** Origine publique des images de la carte (FID-114), absente si aucune n'est joignable. */
  imageOrigin?: string | null;
}

/** Au-delà, l'émission n'attend plus Google : le lien complet, signé localement, prend le relais. */
const preparationTimeoutMs = 6_000;

export interface GoogleWalletResponse {
  status: number;
}

/** Transport authentifié vers walletobjects.googleapis.com (OAuth du compte de service). */
export interface GoogleWalletTransport {
  request(
    method: 'POST' | 'PATCH',
    path: string,
    body: Record<string, unknown>,
  ): Promise<GoogleWalletResponse>;
}

export const googleWalletSaveUrl = 'https://pay.google.com/gp/v/save/';
const issuerIdPattern = /^\d{1,32}$/u;
const resourceSuffixPattern = /^[A-Za-z0-9._-]{1,200}$/u;

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

export class GoogleWalletCardProvider implements WalletCardProvider {
  readonly kind = 'GOOGLE_WALLET' as const;
  /**
   * Dernière révision envoyée par carte dans ce processus. Garde locale seulement : l'ordre entre
   * workers est garanti par l'état de synchronisation PostgreSQL (FID-78 étape 2), qui sérialise
   * les envois par carte et ne transmet que la dernière révision.
   */
  private readonly revisions = new Map<string, bigint>();
  /** Dernière apparence envoyée par classe dans ce processus : la classe suit le commerçant. */
  private readonly classes = new Map<string, string>();

  constructor(
    private readonly config: GoogleWalletConfig,
    private readonly transport: GoogleWalletTransport | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!issuerIdPattern.test(config.issuerId))
      throw new Error('Google Wallet issuerId must be numeric.');
    if (!config.serviceAccountEmail.includes('@'))
      throw new Error('Google Wallet service account email is invalid.');
    for (const origin of config.origins)
      if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?$/u.test(origin))
        throw new Error('Google Wallet origins must be https origins.');
    if (!/^https:\/\/[^\s]+$/u.test(config.defaultLogoUrl))
      throw new Error('Google Wallet default logo must be an https URL.');
  }

  classId(content: WalletCardContent): string {
    return this.resourceId(`tenant-${content.tenantId}`);
  }

  objectId(content: WalletCardContent): string {
    return this.resourceId(content.cardId);
  }

  private resourceId(suffix: string): string {
    if (!resourceSuffixPattern.test(suffix)) throw new Error('Unsupported Google Wallet id.');
    return `${this.config.issuerId}.${suffix}`;
  }

  loyaltyClass(content: WalletCardContent): Record<string, unknown> {
    return {
      id: this.classId(content),
      issuerName: content.merchantName,
      programName: content.programName,
      hexBackgroundColor: content.brandColor,
      reviewStatus: 'UNDER_REVIEW',
      countryCode: 'MA',
      programLogo: {
        sourceUri: {
          uri: this.images(content)?.badge ?? content.logoUrl ?? this.config.defaultLogoUrl,
        },
        contentDescription: {
          defaultValue: { language: 'fr', value: content.merchantName },
        },
      },
      classTemplateInfo: {
        cardTemplateOverride: {
          cardRowTemplateInfos: [
            {
              twoItems: {
                startItem: front('object.loyaltyPoints.balance'),
                endItem: front("object.textModulesData['extra']"),
              },
            },
            { oneItem: { item: front("object.textModulesData['reward']") } },
          ],
        },
      },
    };
  }

  private images(content: WalletCardContent) {
    return walletCardImages(this.config.imageOrigin ?? null, content);
  }

  loyaltyObject(content: WalletCardContent): Record<string, unknown> {
    const { arabic, darija } = content;
    const slots = walletCardSlots(content);
    // Un emplacement vide n'est pas envoyé : la liste remplace l'ancienne à chaque mise à jour.
    const textModulesData = (['reward', 'extra'] as const).flatMap((id) => {
      const slot = slots[id];
      return slot
        ? [
            {
              id,
              header: slot.label.fr,
              localizedHeader: localizedLabel(slot.label),
              body: slot.value.fr,
              localizedBody: localizedLabel(slot.value),
            },
          ]
        : [];
    });
    const images = this.images(content);
    return {
      id: this.objectId(content),
      classId: this.classId(content),
      state: content.state === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      ...(content.holderDisplayName ? { accountName: content.holderDisplayName } : {}),
      loyaltyPoints: {
        label: content.balanceLabel,
        localizedLabel: localized(content.balanceLabel, arabic.balanceLabel, darija.balanceLabel),
        balance: { string: walletCardBalance(content) },
      },
      ...(images ? { heroImage: { sourceUri: { uri: images.hero } } } : {}),
      // Sans code connu (mise à jour), le QR déjà enregistré chez Google reste inchangé.
      ...(content.barcode
        ? {
            barcode: {
              type: 'QR_CODE',
              value: content.barcode.value,
              alternateText: content.barcode.alternateText,
            },
          }
        : {}),
      textModulesData,
      // Notification « à proximité » (FID-84) : portée par l'objet, seul renvoyé à chaque mise à
      // jour. Toujours envoyée, même vide, pour effacer un magasin retiré ou suspendu.
      merchantLocations: content.storeLocations.map(({ latitude, longitude }) => ({
        latitude,
        longitude,
      })),
      // Demande d'avis neutre (FID-86, RG-13) : toujours envoyée, même vide, pour retirer un lien
      // supprimé par le commerçant ou devenu inutile (carte inactive).
      linksModuleData: {
        uris: content.reviewLink
          ? [
              {
                id: 'google_review',
                uri: content.reviewLink.uri,
                description: content.reviewLink.label,
                localizedDescription: localized(
                  content.reviewLink.label,
                  arabic.reviewLabel,
                  darija.reviewLabel,
                ),
              },
            ]
          : [],
      },
    };
  }

  /**
   * JWT signé RS256, au format « savetowallet ». `prepared` : la carte existe déjà chez Google, le
   * JWT ne porte que ses identifiants et reste sous les 1 800 caractères conseillés (FID-98).
   */
  signSaveJwt(content: WalletCardContent, prepared = false): string {
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: this.config.serviceAccountEmail,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(this.now().getTime() / 1000),
      origins: [...this.config.origins],
      payload: prepared
        ? { loyaltyObjects: [{ id: this.objectId(content), classId: this.classId(content) }] }
        : {
            loyaltyClasses: [this.loyaltyClass(content)],
            loyaltyObjects: [this.loyaltyObject(content)],
          },
    };
    const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
    const signature = createSign('RSA-SHA256').update(signingInput).sign(this.config.privateKeyPem);
    return `${signingInput}.${base64Url(signature)}`;
  }

  async saveLink(command: WalletCardCommand): Promise<WalletCardSaveLinkResult> {
    if (command.content.state !== 'ACTIVE')
      return { outcome: 'REJECTED', code: 'WALLET_CARD_INACTIVE' };
    if (!command.content.barcode) return { outcome: 'REJECTED', code: 'WALLET_CARD_CODE_REQUIRED' };
    try {
      return {
        outcome: 'READY',
        url: `${googleWalletSaveUrl}${this.signSaveJwt(
          command.content,
          await this.prepare(command.content),
        )}`,
      };
    } catch {
      // Ne jamais remonter le détail : il pourrait citer la clé privée.
      return { outcome: 'REJECTED', code: 'WALLET_SIGNING_FAILED' };
    }
  }

  /** Crée la classe et l'objet avant le lien. Un échec ne bloque jamais l'émission. */
  private async prepare(content: WalletCardContent): Promise<boolean> {
    if (!this.transport) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), preparationTimeoutMs);
    });
    try {
      return await Promise.race([this.createCard(content, this.transport), expired]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async createCard(
    content: WalletCardContent,
    transport: GoogleWalletTransport,
  ): Promise<boolean> {
    const accepted = ({ status }: GoogleWalletResponse) => status >= 200 && status < 300;
    const createdClass = await transport.request(
      'POST',
      '/walletobjects/v1/loyaltyClass',
      this.loyaltyClass(content),
    );
    if (!accepted(createdClass) && createdClass.status !== 409) return false;
    if (accepted(createdClass)) this.rememberClass(content);
    else await this.refreshClass(content, transport);
    const createdObject = await transport.request(
      'POST',
      '/walletobjects/v1/loyaltyObject',
      this.loyaltyObject(content),
    );
    // 409 : carte déjà créée par un envoi précédent, la synchronisation la tient à jour.
    return accepted(createdObject) || createdObject.status === 409;
  }

  private rememberClass(content: WalletCardContent): void {
    this.classes.set(this.classId(content), JSON.stringify(this.loyaltyClass(content)));
  }

  /** Nom, couleur et logo vivent sur la classe : elle est mise à jour quand ils changent. */
  private async refreshClass(
    content: WalletCardContent,
    transport: GoogleWalletTransport,
  ): Promise<GoogleWalletResponse | null> {
    const body = this.loyaltyClass(content);
    if (this.classes.get(this.classId(content)) === JSON.stringify(body)) return null;
    const response = await transport.request(
      'PATCH',
      `/walletobjects/v1/loyaltyClass/${encodeURIComponent(this.classId(content))}`,
      body,
    );
    if (response.status >= 200 && response.status < 300) this.rememberClass(content);
    return response;
  }

  async upsert(command: WalletCardCommand): Promise<WalletCardUpsertResult> {
    if (!this.transport)
      return { outcome: 'REJECTED', retryable: false, code: 'WALLET_PROVIDER_NOT_CONFIGURED' };
    const content = command.content;
    const objectId = this.objectId(content);
    const latest = this.revisions.get(objectId);
    if (latest !== undefined && command.revision < latest)
      return { outcome: 'REJECTED', retryable: false, code: 'WALLET_CARD_STALE_REVISION' };
    this.revisions.set(objectId, command.revision);
    try {
      const refreshed = await this.refreshClass(content, this.transport);
      // Google indisponible : on réessaiera. Un refus définitif (image illisible, classe pas encore
      // créée) ne doit jamais bloquer le solde du client ; la classe est retentée au passage suivant.
      const pending = refreshed && this.outcome(refreshed.status, objectId);
      if (pending?.outcome === 'REJECTED' && pending.retryable) return pending;
      const patched = await this.transport.request(
        'PATCH',
        `/walletobjects/v1/loyaltyObject/${encodeURIComponent(objectId)}`,
        this.loyaltyObject(content),
      );
      if (patched.status !== 404) return this.outcome(patched.status, objectId);
      // Jamais enregistrée et code inconnu : ne pas créer une carte sans QR. Le client l'ajoutera
      // par son lien, qui porte le QR ; la synchronisation réessaiera plus tard.
      if (!content.barcode)
        return { outcome: 'REJECTED', retryable: true, code: 'WALLET_CARD_NOT_SAVED_YET' };

      // Carte jamais enregistrée par le client : créer la classe (409 = déjà là) puis l'objet.
      const created = await this.transport.request(
        'POST',
        '/walletobjects/v1/loyaltyClass',
        this.loyaltyClass(content),
      );
      if (created.status !== 409 && (created.status < 200 || created.status >= 300))
        return this.outcome(created.status, objectId);
      const inserted = await this.transport.request(
        'POST',
        '/walletobjects/v1/loyaltyObject',
        this.loyaltyObject(content),
      );
      if (inserted.status !== 409) return this.outcome(inserted.status, objectId);

      // Objet créé entre-temps par un autre envoi : appliquer quand même ce contenu.
      const repatched = await this.transport.request(
        'PATCH',
        `/walletobjects/v1/loyaltyObject/${encodeURIComponent(objectId)}`,
        this.loyaltyObject(content),
      );
      return this.outcome(repatched.status, objectId);
    } catch {
      return { outcome: 'UNKNOWN', code: 'WALLET_TRANSPORT_FAILED' };
    }
  }

  /**
   * Relance (FID-88) : message au dos de la carte avec notification (TEXT_AND_NOTIFY). Google
   * limite les notifications à 3 par carte et par 24 h ; Fideleoo s'en tient à une.
   */
  async notify(command: WalletCardNotifyCommand): Promise<WalletCardUpsertResult> {
    if (!this.transport)
      return { outcome: 'REJECTED', retryable: false, code: 'WALLET_PROVIDER_NOT_CONFIGURED' };
    if (command.content.state !== 'ACTIVE')
      return { outcome: 'REJECTED', retryable: false, code: 'WALLET_CARD_INACTIVE' };
    const objectId = this.objectId(command.content);
    const { message } = command;
    try {
      const response = await this.transport.request(
        'POST',
        `/walletobjects/v1/loyaltyObject/${encodeURIComponent(objectId)}/addMessage`,
        {
          message: {
            id: message.id,
            header: message.header,
            body: message.body,
            ...(message.arabic || message.darija
              ? {
                  localizedHeader: localized(
                    message.header,
                    message.arabic?.header,
                    message.darija?.header,
                  ),
                  localizedBody: localized(
                    message.body,
                    message.arabic?.body,
                    message.darija?.body,
                  ),
                }
              : {}),
            messageType: 'TEXT_AND_NOTIFY',
            displayInterval: {
              start: { date: message.displayFrom.toISOString() },
              end: { date: message.displayUntil.toISOString() },
            },
          },
        },
      );
      // Carte pas encore ajoutée par le client : on réessaiera plus tard.
      if (response.status === 404)
        return { outcome: 'REJECTED', retryable: true, code: 'WALLET_CARD_NOT_SAVED_YET' };
      return this.outcome(response.status, objectId);
    } catch {
      // Un message renvoyé garde son identifiant : Google ne l'affiche pas deux fois.
      return { outcome: 'UNKNOWN', code: 'WALLET_TRANSPORT_FAILED' };
    }
  }

  private outcome(status: number, objectId: string): WalletCardUpsertResult {
    if (status >= 200 && status < 300) return { outcome: 'APPLIED', providerReference: objectId };
    if (status === 429 || status >= 500)
      return { outcome: 'REJECTED', retryable: true, code: `GOOGLE_WALLET_HTTP_${status}` };
    return { outcome: 'REJECTED', retryable: false, code: `GOOGLE_WALLET_HTTP_${status}` };
  }
}
