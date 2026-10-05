import { operationApiRequest } from '../../../operations/api/proxy';
interface Context {
  params: Promise<{ segments?: string[] }>;
}
async function forward(request: Request, context: Context, method: string) {
  const query = new URL(request.url).searchParams,
    tenant = query.get('tenantId') ?? '',
    parts = (await context.params).segments ?? [],
    uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
  const allowed =
    (parts.length === 1 &&
      ((['policy', 'audit'].includes(parts[0]!) && method === 'GET') ||
        (parts[0] === 'exports' && ['GET', 'POST'].includes(method)))) ||
    (parts[0] === 'exports' &&
      uuid.test(parts[1] ?? '') &&
      method === 'GET' &&
      (parts.length === 2 || (parts.length === 3 && parts[2] === 'download')));
  if (!uuid.test(tenant) || !allowed) return new Response('Not found', { status: 404 });
  query.delete('tenantId');
  const headers: Record<string, string> = {};
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    const key = request.headers.get('idempotency-key');
    if (key) headers['idempotency-key'] = key;
  }
  const response = await operationApiRequest(
    `/tenants/${encodeURIComponent(tenant)}/crm/${parts.map(encodeURIComponent).join('/')}?${query}`,
    { method, headers, body: method === 'POST' ? await request.text() : undefined },
  );
  response.headers.set('cache-control', 'no-store');
  response.headers.set('x-content-type-options', 'nosniff');
  return response;
}
export function GET(request: Request, context: Context) {
  return forward(request, context, 'GET');
}
export function POST(request: Request, context: Context) {
  return forward(request, context, 'POST');
}
