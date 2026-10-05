import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { authkitProxy } from '@workos-inc/authkit-nextjs';

const privateProxy = authkitProxy({
  middlewareAuth: {
    enabled: true,
    unauthenticatedPaths: ['/sign-in', '/callback'],
  },
});

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const path = request.nextUrl.pathname;
  const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
  const read = request.method === 'GET' || request.method === 'HEAD';
  const publicPage =
    read &&
    (path === '/discover' ||
      path === '/discover/' ||
      new RegExp(`^/discover/(stores|merchants)/${uuid}/?$`, 'i').test(path));
  const publicApi =
    (read && new RegExp(`^/discover/api/stores/${uuid}$`, 'i').test(path)) ||
    (request.method === 'POST' && path === '/discover/api/search');
  if ((publicPage || publicApi) && !request.headers.has('next-action')) return NextResponse.next();
  return privateProxy(request, event);
}
