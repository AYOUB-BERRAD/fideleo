import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { authkitProxy } from '@workos-inc/authkit-nextjs';
import { clientAddress, RateLimiter } from './app/_lib/rate-limit';

const protectedProxy = authkitProxy({
  middlewareAuth: {
    enabled: true,
    // FID-81 : l'écran 1 de l'inscription et le renvoi vers l'inscription WorkOS sont publics.
    unauthenticatedPaths: ['/sign-in', '/callback', '/inscription', '/inscription/compte'],
  },
});

const publicDocuments = new Set([
  '/fideleoo',
  '/fideleoo/',
  '/confidentialite',
  '/connexion/interrompue',
  '/conditions',
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.svg',
  // Logo par défaut des cartes Google Wallet, lu par les serveurs de Google (FID-98).
  '/logo-carte.png',
]);
// Pages par métier du site public (FID-108) ; un nom inconnu reçoit la page 404 publique.
const tradePage = /^\/fideleoo\/[a-z-]{1,40}\/?$/u;
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const directoryPage = new RegExp(`^/discover/(stores|merchants)/${uuid}/?$`, 'i');
const directoryStoreApi = new RegExp(`^/discover/api/stores/${uuid}$`, 'i');
// FID-79: public web join (customer sign-in via WorkOS, never a Staff session).
const joinPage = new RegExp(`^/join/(${uuid}(/(sign-in|carte))?|callback)/?$`, 'i');
const joinSignIn = new RegExp(`^/join/${uuid}/sign-in$`, 'i');
// FID-114 : images de la carte Wallet, lues par Apple, Google et Passinstance (ADR-026).
const cardImage = new RegExp(`^/images-carte/${uuid}/\\d{1,9}/[a-z0-9-]{1,40}\\.png$`, 'i');
// FID-80: store terminal activated by link or code (credential checked by the API, never here).
const terminalCookie = 'fideleo_terminal';
const terminalCredential = /^fdt_[A-Za-z0-9_-]{43}$/u;
const terminalPage = /^\/caisse(\/activer)?\/?$/u;
const terminalRoutes = new Set([
  'GET /operations/api/contexts',
  'POST /operations/api/qr',
  'POST /operations/api/activity',
  'POST /operations/api/fulfillment',
  'POST /operations/api/counter-redemption',
  'POST /caisse/api/sortie',
]);

/**
 * Formulaires publics (FID-99) : au-delà de ces volumes par minute et par adresse, la requête est
 * refusée. Les seuils restent larges, car les clients d'un même opérateur mobile ou du Wi-Fi d'un
 * commerce partagent une adresse.
 */
const publicPosts = [
  { route: /^\/caisse\/api\/activation$/u, limiter: new RateLimiter(20) },
  { route: /^\/discover\/api\/search$/u, limiter: new RateLimiter(120) },
  { route: joinSignIn, limiter: new RateLimiter(120) },
  // Création d'une enseigne : ouverte à tout compte connecté (FID-103).
  { route: /^\/inscription\/api\/commerce$/u, limiter: new RateLimiter(20) },
];

function tooMany(request: NextRequest, path: string): NextResponse | null {
  if (request.method !== 'POST') return null;
  const rule = publicPosts.find(({ route }) => route.test(path));
  if (!rule || rule.limiter.accept(clientAddress(request.headers), Date.now())) return null;
  return NextResponse.json(
    { code: 'RATE_LIMITED', detail: 'Trop de demandes. Réessaie dans une minute.' },
    { status: 429, headers: { 'retry-after': '60', 'cache-control': 'no-store' } },
  );
}

/**
 * Session absente ou expirée pendant le travail (FID-102) : un appel fait par une page ne peut pas
 * suivre la redirection vers WorkOS et affichait « Failed to fetch ». Il reçoit un 401 lisible ;
 * une vraie navigation garde la redirection vers la connexion.
 */
async function protectedRequest(
  request: NextRequest,
  event: NextFetchEvent,
): Promise<Awaited<ReturnType<typeof protectedProxy>>> {
  const response = await protectedProxy(request, event);
  const redirected = response && response.status >= 300 && response.status < 400;
  // Un visiteur qui tape l'adresse du site voit la page publique, pas l'écran WorkOS (FID-103).
  if (redirected && request.nextUrl.pathname === '/' && request.method === 'GET')
    return NextResponse.redirect(new URL('/fideleoo', request.nextUrl), {
      status: 307,
      headers: { 'cache-control': 'no-store' },
    });
  const pageCall =
    /\/api(\/|$)/u.test(request.nextUrl.pathname) &&
    request.headers.get('sec-fetch-mode') !== 'navigate';
  if (!pageCall || !redirected) return response;
  return NextResponse.json(
    {
      code: 'SESSION_EXPIRED',
      detail: 'Ta session a expiré. Recharge la page pour te reconnecter.',
    },
    { status: 401, headers: { 'cache-control': 'no-store' } },
  );
}

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const path = request.nextUrl.pathname;
  const read = request.method === 'GET' || request.method === 'HEAD';
  if ((publicDocuments.has(path) || tradePage.test(path)) && !read) {
    return new NextResponse(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  // No public route exempts a Next Server Action from the Staff authentication boundary.
  if (request.headers.has('next-action')) return protectedProxy(request, event);
  const publicPage =
    read &&
    (publicDocuments.has(path) ||
      tradePage.test(path) ||
      path === '/discover' ||
      path === '/discover/' ||
      directoryPage.test(path) ||
      joinPage.test(path) ||
      terminalPage.test(path));
  const publicApi =
    (read && (directoryStoreApi.test(path) || cardImage.test(path))) ||
    (request.method === 'POST' && path === '/discover/api/search') ||
    (request.method === 'POST' && path === '/caisse/api/activation') ||
    // FID-88 : formulaire d'adhésion (consentement WALLET, anniversaire), origine vérifiée.
    (request.method === 'POST' && joinSignIn.test(path));
  const refused = tooMany(request, path);
  if (refused) return refused;
  // An activated terminal reaches only its console routes; the API re-checks every credential.
  const terminalRoute =
    terminalRoutes.has(`${request.method} ${path}`) &&
    terminalCredential.test(request.cookies.get(terminalCookie)?.value ?? '');
  return publicPage || publicApi || terminalRoute
    ? NextResponse.next()
    : protectedRequest(request, event);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
