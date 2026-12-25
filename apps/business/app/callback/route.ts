import { handleAuth } from '@workos-inc/authkit-nextjs';
import { callbackBaseUrl } from './base-url';

/**
 * Retour d'AuthKit. La redirection finale part de l'origine déclarée dans
 * NEXT_PUBLIC_WORKOS_REDIRECT_URI : en développement, Next.js présente la requête comme
 * `localhost` même ouverte sur `127.0.0.1`, et le cookie de session posé sur 127.0.0.1 serait
 * alors absent de la page suivante (boucle vers AuthKit puis `missing_pkce_cookie`).
 */
export const GET = handleAuth({
  returnPathname: '/connexion',
  baseURL: callbackBaseUrl(process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI),
});
