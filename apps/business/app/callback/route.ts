import { handleAuth } from '@workos-inc/authkit-nextjs';
import { NextResponse } from 'next/server';
import { callbackBaseUrl } from './base-url';

const baseURL = callbackBaseUrl(process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI);

/**
 * Retour d'AuthKit. La redirection finale part de l'origine déclarée dans
 * NEXT_PUBLIC_WORKOS_REDIRECT_URI : en développement, Next.js présente la requête comme
 * `localhost` même ouverte sur `127.0.0.1`, et le cookie de session posé sur 127.0.0.1 serait
 * alors absent de la page suivante (boucle vers AuthKit puis `missing_pkce_cookie`).
 */
export const GET = handleAuth({
  returnPathname: '/connexion',
  baseURL,
  // Connexion annulée, lien déjà utilisé ou expiré : une page claire, jamais la réponse JSON
  // d'AuthKit (FID-102). La cause reste dans le journal, sans donnée personnelle.
  onError: ({ error, request }) => {
    const name = error instanceof Error ? error.name : 'unknown';
    console.error(JSON.stringify({ code: 'SIGN_IN_CALLBACK_FAILED', error_name: name }));
    return NextResponse.redirect(
      new URL('/connexion/interrompue', baseURL ?? request.nextUrl.origin),
      303,
    );
  },
});
