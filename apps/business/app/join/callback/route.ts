import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { joinAndIssueCard } from '../_lib/api';
import { readJoinConfig } from '../_lib/config';
import {
  exchangeCode,
  joinCookieTtlMs,
  joinedCardCookie,
  pendingJoinCookie,
  sameState,
  type JoinedCard,
  type PendingJoin,
} from '../_lib/oauth';
import { seal, splitSealed, unseal } from '../_lib/seal';
import { withJoinLanguage } from '../_lib/i18n';

/**
 * Retour de WorkOS : vérifie le state, échange le code (PKCE), rejoint le commerce et émet la
 * carte. Le jeton d'accès n'est jamais renvoyé au navigateur ni conservé.
 */
export async function GET(request: Request) {
  const config = readJoinConfig();
  const url = new URL(request.url);
  const origin = config?.publicOrigin ?? url.origin;
  const jar = await cookies();
  const now = new Date();
  const pending = config
    ? unseal<PendingJoin>(jar.get(pendingJoinCookie)?.value, config.cookieSecret, now)
    : null;
  if (!config || !pending) return NextResponse.redirect(new URL('/discover', origin), 303);

  const redirectTo = (path: string) => {
    const response = NextResponse.redirect(
      new URL(withJoinLanguage(path, pending.language), origin),
      303,
    );
    response.cookies.delete({ name: pendingJoinCookie, path: '/join' });
    response.headers.set('cache-control', 'no-store');
    response.headers.set('referrer-policy', 'no-referrer');
    return response;
  };
  const code = url.searchParams.get('code');
  if (!sameState(pending.state, url.searchParams.get('state')) || !code)
    return redirectTo(`/join/${pending.storeId}?erreur=connexion`);

  let outcome;
  try {
    const accessToken = await exchangeCode(config, code, pending.codeVerifier);
    outcome = await joinAndIssueCard(
      config.apiUrl,
      pending.tenantId,
      accessToken,
      fetch,
      pending.preferences,
    );
  } catch (error) {
    // Trace serveur sans donnée client : ces messages ne portent qu'une étape et un code HTTP.
    console.error('join-callback-failed', error instanceof Error ? error.message : 'unknown');
    return redirectTo(`/join/${pending.storeId}?erreur=indisponible`);
  }
  if (outcome.status !== 'READY') return redirectTo(`/join/${pending.storeId}?erreur=ferme`);

  const card: JoinedCard = {
    storeId: pending.storeId,
    tenantName: pending.tenantName,
    code: outcome.code,
    googleWalletSaveUrl: outcome.googleWalletSaveUrl,
    appleWalletSaveUrl: outcome.appleWalletSaveUrl,
    ...(pending.language && pending.language !== 'fr' ? { language: pending.language } : {}),
    ...(pending.preferences?.withdrawConsent ? { consentWithdrawn: true } : {}),
  };
  const response = redirectTo(`/join/${pending.storeId}/carte`);
  const sealCard = (value: JoinedCard) =>
    splitSealed(joinedCardCookie, seal(value, config.cookieSecret, now, joinCookieTtlMs));
  // Lien hors norme : la carte et son code restent affichés, sans le bouton Google.
  const chunks = sealCard(card) ?? sealCard({ ...card, googleWalletSaveUrl: null }) ?? [];
  for (const { name, value } of chunks)
    response.cookies.set(name, value, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'lax',
      path: '/join',
      maxAge: value ? joinCookieTtlMs / 1000 : 0,
    });
  return response;
}
