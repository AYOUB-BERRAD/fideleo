interface Context {
  params: Promise<{ segments?: string[] }>;
}
async function forward(request: Request, context: Context, method: 'GET' | 'POST') {
  const parts = (await context.params).segments ?? [];
  if (
    !(
      (method === 'POST' && parts.length === 1 && parts[0] === 'search') ||
      (method === 'GET' &&
        parts.length === 2 &&
        parts[0] === 'stores' &&
        /^[a-f0-9-]{36}$/iu.test(parts[1]!))
    )
  )
    return new Response('Not found', { status: 404 });
  try {
    const body = method === 'POST' ? await request.text() : undefined;
    if (body && body.length > 8192) return new Response('Request too large', { status: 413 });
    const response = await fetch(
      `${process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1'}/public/directory/${parts.join('/')}`,
      {
        method,
        body,
        headers: body ? { 'content-type': 'application/json' } : {},
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      },
    );
    return new Response(await response.text(), {
      status: response.status,
      headers: {
        'content-type': response.headers.get('content-type') ?? 'application/json',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    });
  } catch {
    return Response.json(
      { code: 'DIRECTORY_UNAVAILABLE' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
}
export function GET(request: Request, context: Context) {
  return forward(request, context, 'GET');
}
export function POST(request: Request, context: Context) {
  return forward(request, context, 'POST');
}
