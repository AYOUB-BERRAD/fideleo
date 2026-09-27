import { operationApiRequest } from '../../../operations/api/proxy';

interface RouteContext {
  params: Promise<{ segments?: string[] }>;
}

async function forward(request: Request, context: RouteContext, method: string) {
  const query = new URL(request.url).searchParams;
  const tenantId = query.get('tenantId') ?? '';
  const segments = (await context.params).segments ?? [];
  if (segments[0] !== 'programs') return new Response('Not found', { status: 404 });
  const body = method === 'GET' ? undefined : await request.text();
  return operationApiRequest(`/business/${segments.map(encodeURIComponent).join('/')}`, {
    method,
    headers: {
      'x-tenant-id': tenantId,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(request.headers.get('if-match') ? { 'if-match': request.headers.get('if-match')! } : {}),
      ...(request.headers.get('if-draft-match')
        ? { 'if-draft-match': request.headers.get('if-draft-match')! }
        : {}),
    },
    body,
  });
}

export function GET(request: Request, context: RouteContext) {
  return forward(request, context, 'GET');
}

export function POST(request: Request, context: RouteContext) {
  return forward(request, context, 'POST');
}

export function PUT(request: Request, context: RouteContext) {
  return forward(request, context, 'PUT');
}

export function PATCH(request: Request, context: RouteContext) {
  return forward(request, context, 'PATCH');
}
