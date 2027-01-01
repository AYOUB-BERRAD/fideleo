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
 * Adaptateur Apple Wallet via Passinstance (FID-91, ADR-014 §9).
 *
 * Passinstance signe et héberge la carte Apple (.pkpass) et envoie les mises à jour aux
 * téléphones. Fideleo cherche la carte par son identifiant externe `card-<uuid>`, la modifie si elle
 * existe et la crée sinon, avec un modèle du studio Passinstance qui lit les attributs ci-dessous.
 * L'API refuse (422) toute propriété inconnue : n'envoyer que les champs documentés. Aucune donnée
 * de contact du client n'est envoyée. La clé d'API n'apparaît dans aucune erreur.
 */

export interface PassinstanceConfig {
  apiKey: string;
  templateId: string;
  /** Adresse de l'API, `https://api.passinstance.com/api/v1` par défaut. */
  apiUrl: string;
}

export type PassinstanceFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ status: number; json(): Promise<unknown> }>;

const requestTimeoutMs = 15_000;
/** Lien d'ajout accepté : https chez Passinstance seulement. */
const saveUrlPattern = /^https:\/\/(?:[A-Za-z0-9-]+\.)*passinstance\.com\/[^\s]*$/u;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Les réponses sont enveloppées (`{ success, data }`) ; on lit `data` s'il existe. */
function payload(value: unknown): Record<string, unknown> {
  const body = record(value) ?? {};
  return record(body.data) ?? body;
}

export class PassinstanceCardProvider implements WalletCardProvider {
  readonly kind = 'APPLE_WALLET' as const;

  constructor(
    private readonly config: PassinstanceConfig,
    private readonly fetch: PassinstanceFetch,
  ) {
    if (!/^https:\/\//u.test(config.apiUrl)) throw new Error('Passinstance API must use https.');
    if (config.apiKey.length === 0 || config.templateId.length === 0)
      throw new Error('Passinstance needs an API key and a template.');
  }

  /** Attributs lus par le modèle Passinstance : textes français, puis arabes (FID-90). */
  attributes(content: WalletCardContent): Record<string, string> {
    const stamps = content.stamps
      ? `${'●'.repeat(content.stamps.filled)}${'○'.repeat(
          content.stamps.total - content.stamps.filled,
        )}`
      : '';
    return {
      merchantName: content.merchantName,
      programName: content.programName,
      holderName: content.holderDisplayName ?? '',
      balanceLabel: content.balanceLabel,
      balanceLabelAr: content.arabic.balanceLabel,
      // Passinstance n'affiche pas une valeur sans aucune lettre ni signe de texte (« 3 ») :
      // un caractère invisible (U+2060) la fait passer pour du texte.
      balanceValue: `${content.balanceValue}\u2060`,
      stamps,
      stampsLabel: walletCardLabels.stamps.fr,
      stampsLabelAr: walletCardLabels.stamps.ar,
      nextRewardLabel: walletCardLabels.nextReward.fr,
      nextRewardLabelAr: walletCardLabels.nextReward.ar,
      nextReward: content.nextRewardLabel ?? '',
      nextRewardAr: content.arabic.nextRewardLabel ?? '',
      withdrawalCodeLabel: walletCardLabels.withdrawalCode.fr,
      withdrawalCodeLabelAr: walletCardLabels.withdrawalCode.ar,
      // Toujours envoyé (vide hors récompense disponible) pour effacer un ancien code.
      withdrawalCode: content.withdrawalCode ?? walletCardLabels.noWithdrawal.fr,
      withdrawalCodeAr: content.withdrawalCode ?? walletCardLabels.noWithdrawal.ar,
      reviewUrl: content.reviewLink?.uri ?? '',
      reviewLabel: content.reviewLink?.label ?? '',
      reviewLabelAr: content.reviewLink ? content.arabic.reviewLabel : '',
    };
  }

  /** Affichage de la carte : champs acceptés à la création comme à la modification. */
  updateBody(content: WalletCardContent): Record<string, unknown> {
    return {
      backgroundColor: content.brandColor,
      foregroundColor: '#FFFFFF',
      attributes: this.attributes(content),
      // Notification « à proximité » (FID-84) : Apple accepte jusqu'à 10 positions.
      locations: content.storeLocations.map(({ latitude, longitude }) => ({
        latitude,
        longitude,
      })),
    };
  }

  /** Corps de création : l'affichage, le modèle, l'identifiant externe et le QR. */
  createBody(
    content: WalletCardContent,
    barcode: NonNullable<WalletCardContent['barcode']>,
  ): Record<string, unknown> {
    const display = this.updateBody(content);
    return {
      ...display,
      templateId: this.config.templateId,
      externalId: content.cardId,
      organizationName: content.merchantName,
      labelColor: '#FFFFFF',
      attributes: { ...this.attributes(content), qrText: barcode.alternateText },
      barcodeValue: barcode.value,
      barcodeAltText: barcode.alternateText,
    };
  }

  /**
   * Lien d'ajout. L'upsert de Passinstance n'accepte ni QR ni couleurs : on cherche donc la carte,
   * on la modifie si elle existe (nouveau scan de l'affiche), on la crée sinon.
   */
  async saveLink(command: WalletCardCommand): Promise<WalletCardSaveLinkResult> {
    const { content } = command;
    if (content.state !== 'ACTIVE') return { outcome: 'REJECTED', code: 'WALLET_CARD_INACTIVE' };
    if (!content.barcode) return { outcome: 'REJECTED', code: 'WALLET_CARD_CODE_MISSING' };
    let response;
    let data: Record<string, unknown>;
    try {
      const found = await this.find(content.cardId);
      if (found.status === 404) {
        response = await this.request('POST', '/passes', this.createBody(content, content.barcode));
        data = payload(response.body);
      } else {
        if (found.status < 200 || found.status >= 300)
          return { outcome: 'REJECTED', code: `PASSINSTANCE_HTTP_${found.status}` };
        const existing = payload(found.body);
        if (typeof existing.id !== 'string' && typeof existing.id !== 'number')
          return { outcome: 'REJECTED', code: 'PASSINSTANCE_PASS_ID_MISSING' };
        response = await this.request(
          'PATCH',
          `/passes/${encodeURIComponent(String(existing.id))}`,
          this.updateBody(content),
        );
        data = { ...existing, ...payload(response.body) };
      }
    } catch {
      return { outcome: 'REJECTED', code: 'WALLET_TRANSPORT_FAILED' };
    }
    if (response.status < 200 || response.status >= 300)
      return { outcome: 'REJECTED', code: `PASSINSTANCE_HTTP_${response.status}` };
    const url = [data.passAccessUrl, data.downloadURL].find(
      (candidate): candidate is string =>
        typeof candidate === 'string' && saveUrlPattern.test(candidate),
    );
    return url
      ? { outcome: 'READY', url }
      : { outcome: 'REJECTED', code: 'PASSINSTANCE_LINK_MISSING' };
  }

  /**
   * Mise à jour d'une carte déjà créée à l'émission. Jamais de création ici : une carte Apple
   * sans QR serait inutilisable en caisse.
   */
  async upsert(command: WalletCardCommand): Promise<WalletCardUpsertResult> {
    const { content } = command;
    try {
      const found = await this.find(content.cardId);
      if (found.status === 404)
        return content.state === 'ACTIVE'
          ? { outcome: 'REJECTED', retryable: false, code: 'WALLET_CARD_NOT_ISSUED' }
          : { outcome: 'APPLIED', providerReference: content.cardId };
      if (found.status < 200 || found.status >= 300)
        return this.outcome(found.status, content.cardId);
      const id = payload(found.body).id;
      if (typeof id !== 'string' && typeof id !== 'number')
        return { outcome: 'REJECTED', retryable: false, code: 'PASSINSTANCE_PASS_ID_MISSING' };
      const passId = encodeURIComponent(String(id));
      // Carte révoquée ou Membership fermée : la carte Apple est annulée.
      const response =
        content.state === 'ACTIVE'
          ? await this.request('PATCH', `/passes/${passId}`, this.updateBody(content))
          : await this.request('POST', `/passes/voiding/${passId}/void`, { voided: true });
      return this.outcome(response.status, content.cardId);
    } catch {
      return { outcome: 'UNKNOWN', code: 'WALLET_TRANSPORT_FAILED' };
    }
  }

  /** Les relances sur les cartes Apple viendront à l'étape 2 (FID-91). */
  async notify(_command: WalletCardNotifyCommand): Promise<WalletCardUpsertResult> {
    void _command;
    return { outcome: 'REJECTED', retryable: false, code: 'WALLET_PROVIDER_NOT_SUPPORTED' };
  }

  private find(cardId: string): Promise<{ status: number; body: unknown }> {
    return this.request('GET', `/passes/by-external-id/${encodeURIComponent(cardId)}`);
  }

  private async request(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; body: unknown }> {
    const response = await this.fetch(`${this.config.apiUrl}${path}`, {
      method,
      headers: {
        'x-api-key': this.config.apiKey,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const parsed: unknown = await response.json().catch(() => null);
    return { status: response.status, body: parsed };
  }

  private outcome(status: number, reference: string): WalletCardUpsertResult {
    if (status >= 200 && status < 300) return { outcome: 'APPLIED', providerReference: reference };
    if (status === 408 || status === 429 || status >= 500)
      return { outcome: 'REJECTED', retryable: true, code: `PASSINSTANCE_HTTP_${status}` };
    return { outcome: 'REJECTED', retryable: false, code: `PASSINSTANCE_HTTP_${status}` };
  }
}

export function createPassinstanceCardProvider(
  config: PassinstanceConfig,
  fetchImplementation: PassinstanceFetch,
): PassinstanceCardProvider {
  return new PassinstanceCardProvider(config, fetchImplementation);
}
