/**
 * Configuration de l'adhésion web (FID-79). Tout ou rien : sans elle, la page s'affiche mais la
 * connexion reste fermée (« indisponible »), sans jamais exposer de détail au navigateur.
 */
export interface JoinConfig {
  apiUrl: string;
  customerClientId: string;
  /** Origine publique de l'application (https en production), pour l'adresse de retour OAuth. */
  publicOrigin: string;
  /** Secret de chiffrement des cookies d'adhésion (32 caractères au moins). */
  cookieSecret: string;
  secureCookies: boolean;
}

export function readJoinConfig(
  environment: Record<string, string | undefined> = process.env,
): JoinConfig | null {
  const customerClientId = environment.WORKOS_CUSTOMER_CLIENT_ID ?? '';
  const publicOrigin = (environment.JOIN_PUBLIC_ORIGIN ?? '').replace(/\/+$/u, '');
  const cookieSecret = environment.JOIN_COOKIE_SECRET ?? '';
  if (!customerClientId || !publicOrigin || cookieSecret.length < 32) return null;
  let origin: URL;
  try {
    origin = new URL(publicOrigin);
  } catch {
    return null;
  }
  const production = environment.NODE_ENV === 'production';
  if (origin.origin !== publicOrigin) return null;
  if (production && origin.protocol !== 'https:') return null;
  return {
    apiUrl: environment.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1',
    customerClientId,
    publicOrigin,
    cookieSecret,
    secureCookies: origin.protocol === 'https:',
  };
}
