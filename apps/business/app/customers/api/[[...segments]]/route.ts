import { operationApiRequest } from '../../../operations/api/proxy';
interface Context {
  params: Promise<{ segments?: string[] }>;
}
async function forward(request: Request, context: Context, method: string) {
  const query = new URL(request.url).searchParams;
  const tenantId = query.get('tenantId') ?? '';
  const segments = (await context.params).segments ?? [];
  const uuid = /^[0-9a-f-]{36}$/iu;
  const allowed =
    segments.length === 0
      ? method === 'GET'
      : (segments.length === 1 && segments[0] === 'search' && method === 'POST') ||
        (uuid.test(segments[0] ?? '') &&
          ((segments.length === 2 &&
            ['customer-360', 'timeline', 'notes'].includes(segments[1] ?? '') &&
            (method === 'GET' || (method === 'POST' && segments[1] === 'notes'))) ||
            (segments.length === 3 &&
              segments[1] === 'notes' &&
              uuid.test(segments[2] ?? '') &&
              method === 'PATCH')));
  if (!uuid.test(tenantId) || !allowed) return new Response('Not found', { status: 404 });
  query.delete('tenantId');
  const response = await operationApiRequest(
    `/tenants/${encodeURIComponent(tenantId)}/memberships${segments.length ? '/' + segments.map(encodeURIComponent).join('/') : ''}?${query}`,
    {
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : await request.text(),
    },
  );
  response.headers.set('cache-control', 'no-store');
  return response;
}
export function GET(request: Request, context: Context) {
  return forward(request, context, 'GET');
}
export function POST(request: Request, context: Context) {
  return forward(request, context, 'POST');
}
export function PATCH(request: Request, context: Context) {
  return forward(request, context, 'PATCH');
}
