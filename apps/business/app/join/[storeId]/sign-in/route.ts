import { NextResponse } from 'next/server';
import { fetchJoinStore, isStoreId } from '../../_lib/api';
import { readJoinConfig } from '../../_lib/config';
import {
  authorizationUrl,
  isJoinProvider,
  joinCookieTtlMs,
  newPkce,
  pendingJoinCookie,
  readJoinLanguage,
  readJoinPreferences,
  type JoinPreferences,
  type PendingJoin,
} from '../../_lib/oauth';
import { seal } from '../../_lib/seal';
import { isJoinLanguage, withJoinLanguage, type JoinLanguage } from '../../_lib/i18n';

interface Context {
  params: Promise<{ storeId: string }>;
}

function back(storeId: string, reason: string, origin: string, language?: JoinLanguage) {
  return NextResponse.redirect(
    new URL(withJoinLanguage(`/join/${storeId}?erreur=${reason}`, language), origin),
    303,
  );
}

/** Démarre la connexion Google, Apple ou code e-mail pour rejoindre le commerce du magasin. */
export async function GET(request: Request, context: Context) {
  const { storeId } = await context.params;
  const query = new URL(request.url).searchParams;
  const language = query.get('langue');
  return start(
    request,
    storeId,
    query.get('avec'),
    undefined,
    isJoinLanguage(language) ? language : undefined,
  );
}

/**
 * Formulaire de l'écran d'adhésion (FID-88 étape 2) : même départ, avec le consentement WALLET
 * et l'anniversaire facultatif. Refusé s'il ne vient pas de l'origine publique de Fideleoo.
 */
export async function POST(request: Request, context: Context) {
  const { storeId } = await context.params;
  const config = readJoinConfig();
  const origin = config?.publicOrigin ?? new URL(request.url).origin;
  if (request.headers.get('origin') !== origin) return new Response('Forbidden', { status: 403 });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  const provider = form.get('avec');
  return start(
    request,
    storeId,
    typeof provider === 'string' ? provider : null,
    readJoinPreferences(form),
    readJoinLanguage(form),
  );
}

async function start(
  request: Request,
  storeId: string,
  provider: string | null,
  preferences: JoinPreferences | undefined,
  language: JoinLanguage | undefined,
) {
  const config = readJoinConfig();
  const origin = config?.publicOrigin ?? new URL(request.url).origin;
  if (!isStoreId(storeId)) return new Response('Not found', { status: 404 });
  if (!isJoinProvider(provider)) return back(storeId, 'connexion', origin, language);
  if (!config) return back(storeId, 'indisponible', origin, language);

  let store;
  try {
    store = await fetchJoinStore(config.apiUrl, storeId);
  } catch {
    return back(storeId, 'indisponible', origin, language);
  }
  if (!store) return new Response('Not found', { status: 404 });

  const pkce = newPkce();
  const pending: PendingJoin = {
    state: pkce.state,
    codeVerifier: pkce.codeVerifier,
    storeId,
    tenantId: store.tenantId,
    tenantName: store.tenantName,
    ...(preferences ? { preferences } : {}),
    ...(language && language !== 'fr' ? { language } : {}),
  };
  const response = NextResponse.redirect(authorizationUrl(config, provider, pkce), 303);
  response.cookies.set(
    pendingJoinCookie,
    seal(pending, config.cookieSecret, new Date(), joinCookieTtlMs),
    {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'lax',
      path: '/join',
      maxAge: joinCookieTtlMs / 1000,
    },
  );
  response.headers.set('cache-control', 'no-store');
  response.headers.set('referrer-policy', 'no-referrer');
  return response;
}
