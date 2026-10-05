import { operationApiRequest } from '../../../operations/api/proxy';
interface Context {
  params: Promise<{ segments?: string[] }>;
}
async function forward(request: Request, context: Context, method: string) {
  const query = new URL(request.url).searchParams,
    tenant = query.get('tenantId') ?? '';
  const parts = (await context.params).segments ?? [];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
  const allowed =
    parts.length === 0
      ? ['GET', 'POST'].includes(method)
      : parts.length === 1 &&
        ((parts[0] === 'preview' && method === 'POST') ||
          (parts[0] === 'capabilities' && method === 'GET') ||
          (uuid.test(parts[0] ?? '') && ['GET', 'PUT'].includes(method)));
  if (!uuid.test(tenant) || !allowed) return new Response('Not found', { status: 404 });
  query.delete('tenantId');
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['content-type'] = 'application/json';
  const match = request.headers.get('if-match');
  if (match) headers['if-match'] = match;
  const response = await operationApiRequest(
    `/tenants/${encodeURIComponent(tenant)}/segments${parts.length ? '/' + parts.map(encodeURIComponent).join('/') : ''}?${query}`,
    {
      method,
      headers,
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
export function PUT(request: Request, context: Context) {
  return forward(request, context, 'PUT');
}
