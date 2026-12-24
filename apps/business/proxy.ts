import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { authkitProxy } from '@workos-inc/authkit-nextjs';

const protectedProxy = authkitProxy({
  middlewareAuth: {
    enabled: true,
    // FID-81 : l'écran 1 de l'inscription et le renvoi vers l'inscription WorkOS sont publics.
    unauthenticatedPaths: ['/sign-in', '/callback', '/inscription', '/inscription/compte'],
  },
});

const publicDocuments = new Set([
  '/fideleo',
  '/fideleo/',
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.svg',
  // Logo par défaut des cartes Google Wallet, lu par les serveurs de Google (FID-98).
  '/logo-carte.png',
]);
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const directoryPage = new RegExp(`^/discover/(stores|merchants)/${uuid}/?$`, 'i');
const directoryStoreApi = new RegExp(`^/discover/api/stores/${uuid}$`, 'i');
// FID-79: public web join (customer sign-in via WorkOS, never a Staff session).
const joinPage = new RegExp(`^/join/(${uuid}(/(sign-in|carte))?|callback)/?$`, 'i');
const joinSignIn = new RegExp(`^/join/${uuid}/sign-in$`, 'i');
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

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const path = request.nextUrl.pathname;
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (publicDocuments.has(path) && !read) {
    return new NextResponse(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  // No public route exempts a Next Server Action from the Staff authentication boundary.
  if (request.headers.has('next-action')) return protectedProxy(request, event);
  const publicPage =
    read &&
    (publicDocuments.has(path) ||
      path === '/discover' ||
      path === '/discover/' ||
      directoryPage.test(path) ||
      joinPage.test(path) ||
      terminalPage.test(path));
  const publicApi =
    (read && directoryStoreApi.test(path)) ||
    (request.method === 'POST' && path === '/discover/api/search') ||
    (request.method === 'POST' && path === '/caisse/api/activation') ||
    // FID-88 : formulaire d'adhésion (consentement WALLET, anniversaire), origine vérifiée.
    (request.method === 'POST' && joinSignIn.test(path));
  // An activated terminal reaches only its console routes; the API re-checks every credential.
  const terminalRoute =
    terminalRoutes.has(`${request.method} ${path}`) &&
    terminalCredential.test(request.cookies.get(terminalCookie)?.value ?? '');
  return publicPage || publicApi || terminalRoute
    ? NextResponse.next()
    : protectedProxy(request, event);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
