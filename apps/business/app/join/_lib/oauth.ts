import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { WorkOS } from '@workos-inc/node';
import type { JoinConfig } from './config';
import { isJoinLanguage, type JoinLanguage } from './i18n';

/**
 * Connexion du client web (FID-79, ADR-011) : application WorkOS Customer en client public PKCE.
 * Le code verifier et le state restent côté serveur, dans un cookie chiffré de 10 minutes.
 */
export const joinProviders = {
  google: 'GoogleOAuth',
  apple: 'AppleOAuth',
  email: 'authkit',
} as const;
export type JoinProvider = keyof typeof joinProviders;

export function isJoinProvider(value: string | null): value is JoinProvider {
  return value !== null && Object.hasOwn(joinProviders, value);
}

export interface PendingJoin {
  state: string;
  codeVerifier: string;
  storeId: string;
  tenantId: string;
  tenantName: string;
  /** Choix du client sur l'écran d'adhésion (FID-88 étape 2) ; absent = aucun consentement. */
  preferences?: JoinPreferences;
  /** Langue des pages client (FID-90) ; absente = français. */
  language?: JoinLanguage;
}

/**
 * Consentement WALLET (case non cochée par défaut) et anniversaire facultatif, enregistré
 * seulement avec ce consentement (ADR-020 §8).
 */
export interface JoinPreferences {
  walletConsent: boolean;
  /** Le client retire l'accord donné plus tôt (FID-99) : l'emporte sur la case d'accord. */
  withdrawConsent?: boolean;
  birthday: { month: number; day: number } | null;
  /** Langue du texte de consentement réellement affiché (FID-90) ; absente = français. */
  language?: JoinLanguage;
}

const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Lit les champs du formulaire d'adhésion ; un anniversaire incomplet ou invalide est ignoré. */
export function readJoinPreferences(form: FormData): JoinPreferences {
  const withdrawConsent = form.get('retrait') === 'oui';
  const walletConsent = !withdrawConsent && form.get('wallet') === 'oui';
  const month = Number(form.get('mois'));
  const day = Number(form.get('jour'));
  const valid =
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12 &&
    Number.isInteger(day) &&
    day >= 1 &&
    day <= daysInMonth[month - 1]!;
  const language = readJoinLanguage(form);
  return {
    walletConsent,
    ...(withdrawConsent ? { withdrawConsent } : {}),
    birthday: walletConsent && valid ? { month, day } : null,
    ...(language && language !== 'fr' ? { language } : {}),
  };
}

/** Carte émise, gardée 10 minutes pour afficher la page « Ta carte est prête ». */
export interface JoinedCard {
  storeId: string;
  tenantName: string;
  code: string;
  googleWalletSaveUrl: string | null;
  /** Absent sur une carte émise avant FID-91. */
  appleWalletSaveUrl?: string | null;
  language?: JoinLanguage;
  /** L'accord WALLET vient d'être retiré : la page le confirme. */
  consentWithdrawn?: boolean;
}

/** Langue choisie sur le formulaire, si elle est connue. */
export function readJoinLanguage(form: FormData): JoinLanguage | undefined {
  const value = form.get('langue');
  return isJoinLanguage(value) ? value : undefined;
}

export const pendingJoinCookie = 'fideleo_join_pending';
export const joinedCardCookie = 'fideleo_join_card';
export const joinCookieTtlMs = 10 * 60 * 1000;

export function newPkce(): { state: string; codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url');
  return {
    state: randomBytes(24).toString('base64url'),
    codeVerifier,
    codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
  };
}

export function sameState(expected: string, received: string | null): boolean {
  if (received === null) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function joinCallbackUrl(config: JoinConfig): string {
  return `${config.publicOrigin}/join/callback`;
}

function workos(config: JoinConfig): WorkOS {
  return new WorkOS({ clientId: config.customerClientId });
}

export function authorizationUrl(
  config: JoinConfig,
  provider: JoinProvider,
  pkce: { state: string; codeChallenge: string },
): string {
  return workos(config).userManagement.getAuthorizationUrl({
    clientId: config.customerClientId,
    provider: joinProviders[provider],
    redirectUri: joinCallbackUrl(config),
    state: pkce.state,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: 'S256',
  });
}

export async function exchangeCode(
  config: JoinConfig,
  code: string,
  codeVerifier: string,
): Promise<string> {
  const result = await workos(config).userManagement.authenticateWithCodeAndVerifier({
    clientId: config.customerClientId,
    code,
    codeVerifier,
  });
  return result.accessToken;
}
