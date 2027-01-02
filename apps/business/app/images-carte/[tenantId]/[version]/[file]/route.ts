const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

/** Images publiques de la carte Wallet, dessinées par l'API (FID-114, ADR-026). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string; version: string; file: string }> },
): Promise<Response> {
  const { tenantId, version, file } = await params;
  const path = [tenantId, version, file].map(encodeURIComponent).join('/');
  const response = await fetch(`${apiBase}/public/wallet-card-images/${path}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!response?.ok || response.headers.get('content-type') !== 'image/png')
    return new Response(null, {
      status: response?.status === 404 ? 404 : 503,
      headers: { 'cache-control': 'no-store' },
    });
  return new Response(response.body, {
    headers: {
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': response.headers.get('cache-control') ?? 'public, max-age=300',
    },
  });
}
