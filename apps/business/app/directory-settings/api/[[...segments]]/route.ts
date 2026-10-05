import { operationApiRequest } from '../../../operations/api/proxy';
interface Context {
  params: Promise<{ segments?: string[] }>;
}
async function forward(request: Request, context: Context, method: 'GET' | 'PUT') {
  const tenant = new URL(request.url).searchParams.get('tenantId') ?? '',
    parts = (await context.params).segments ?? [];
  const uuid = /^[a-f0-9-]{36}$/iu;
  if (
    !uuid.test(tenant) ||
    !(
      parts.length === 0 ||
      (method === 'PUT' && parts.length === 2 && parts[0] === 'stores' && uuid.test(parts[1]!))
    )
  )
    return new Response('Not found', { status: 404 });
  try {
    const response = await operationApiRequest(
      `/tenants/${tenant}/directory${parts.length ? '/' + parts.join('/') : ''}`,
      {
        method,
        headers: method === 'PUT' ? { 'content-type': 'application/json' } : {},
        body: method === 'PUT' ? await request.text() : undefined,
      },
    );
    response.headers.set('cache-control', 'no-store');
    return response;
  } catch {
    return Response.json({ code: 'DIRECTORY_UNAVAILABLE' }, { status: 503 });
  }
}
export function GET(request: Request, context: Context) {
  return forward(request, context, 'GET');
}
export function PUT(request: Request, context: Context) {
  return forward(request, context, 'PUT');
}
