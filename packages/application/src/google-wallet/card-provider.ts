import { createSign } from 'node:crypto';
import {
  walletCardLabels,
  type WalletCardCommand,
  type WalletCardContent,
  type WalletCardNotifyCommand,
  type WalletCardProvider,
  type WalletCardSaveLinkResult,
  type WalletCardUpsertResult,
} from '@fideleo/domain';

/**
 * Texte français par défaut, avec sa traduction arabe (FID-90, ADR-022) : Google affiche celle
 * qui correspond à la langue du téléphone.
 */
function localized(french: string, arabic: string | null): Record<string, unknown> {
  return {
    defaultValue: { language: 'fr', value: french },
    ...(arabic ? { translatedValues: [{ language: 'ar', value: arabic }] } : {}),
  };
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
}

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
      ...(content.logoUrl
        ? {
            programLogo: {
              sourceUri: { uri: content.logoUrl },
              contentDescription: {
                defaultValue: { language: 'fr', value: content.merchantName },
              },
            },
          }
        : {}),
    };
  }

  loyaltyObject(content: WalletCardContent): Record<string, unknown> {
    const { arabic } = content;
    const textModulesData = [
      ...(content.stamps
        ? [
            {
              id: 'stamps',
              header: walletCardLabels.stamps.fr,
              localizedHeader: localized(walletCardLabels.stamps.fr, walletCardLabels.stamps.ar),
              body: `${'●'.repeat(content.stamps.filled)}${'○'.repeat(
                content.stamps.total - content.stamps.filled,
              )}`,
            },
          ]
        : []),
      ...(content.nextRewardLabel
        ? [
            {
              id: 'next_reward',
              header: walletCardLabels.nextReward.fr,
              localizedHeader: localized(
                walletCardLabels.nextReward.fr,
                walletCardLabels.nextReward.ar,
              ),
              body: content.nextRewardLabel,
              localizedBody: localized(content.nextRewardLabel, arabic.nextRewardLabel),
            },
          ]
        : []),
      // Toujours présent (vide hors récompense disponible) pour effacer un ancien code au PATCH.
      {
        id: 'withdrawal_code',
        header: walletCardLabels.withdrawalCode.fr,
        localizedHeader: localized(
          walletCardLabels.withdrawalCode.fr,
          walletCardLabels.withdrawalCode.ar,
        ),
        body: content.withdrawalCode ?? walletCardLabels.noWithdrawal.fr,
        ...(content.withdrawalCode
          ? {}
          : {
              localizedBody: localized(
                walletCardLabels.noWithdrawal.fr,
                walletCardLabels.noWithdrawal.ar,
              ),
            }),
      },
    ];
    return {
      id: this.objectId(content),
      classId: this.classId(content),
      state: content.state === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      ...(content.holderDisplayName ? { accountName: content.holderDisplayName } : {}),
      loyaltyPoints: {
        label: content.balanceLabel,
        localizedLabel: localized(content.balanceLabel, arabic.balanceLabel),
        balance: { string: content.balanceValue },
      },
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
                localizedDescription: localized(content.reviewLink.label, arabic.reviewLabel),
              },
            ]
          : [],
      },
    };
  }

  /** JWT signé RS256, au format « savetowallet ». */
  signSaveJwt(content: WalletCardContent): string {
    const header = { alg: 'RS256', typ: 'JWT' };
    const claims = {
      iss: this.config.serviceAccountEmail,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(this.now().getTime() / 1000),
      origins: [...this.config.origins],
      payload: {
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
        url: `${googleWalletSaveUrl}${this.signSaveJwt(command.content)}`,
      };
    } catch {
      // Ne jamais remonter le détail : il pourrait citer la clé privée.
      return { outcome: 'REJECTED', code: 'WALLET_SIGNING_FAILED' };
    }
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
   * limite les notifications à 3 par carte et par 24 h ; Fideleo s'en tient à une.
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
            ...(message.arabic
              ? {
                  localizedHeader: localized(message.header, message.arabic.header),
                  localizedBody: localized(message.body, message.arabic.body),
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
