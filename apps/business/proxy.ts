import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { authkitProxy } from '@workos-inc/authkit-nextjs';

const protectedProxy = authkitProxy({
  middlewareAuth: {
    enabled: true,
    unauthenticatedPaths: ['/sign-in', '/callback'],
  },
});

const publicDocuments = new Set([
  '/fideleo',
  '/fideleo/',
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.svg',
]);
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const directoryPage = new RegExp(`^/discover/(stores|merchants)/${uuid}/?$`, 'i');
const directoryStoreApi = new RegExp(`^/discover/api/stores/${uuid}$`, 'i');
// FID-79: public web join (customer sign-in via WorkOS, never a Staff session).
const joinPage = new RegExp(`^/join/(${uuid}(/(sign-in|carte))?|callback)/?$`, 'i');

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
      joinPage.test(path));
  const publicApi =
    (read && directoryStoreApi.test(path)) ||
    (request.method === 'POST' && path === '/discover/api/search');
  return publicPage || publicApi ? NextResponse.next() : protectedProxy(request, event);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
