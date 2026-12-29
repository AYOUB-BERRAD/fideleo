import { withAuth } from '@workos-inc/authkit-nextjs';
import { NextResponse } from 'next/server';
import { apiFetch } from '../../../_lib/api-fetch';

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';
const segment = /^[a-z0-9-]{1,40}$/u;
const maxBodyBytes = 16_384;

type Context = { params: Promise<{ path: string[] }> };

/**
 * Console superadmin (FID-83, ADR-017) : relaie vers `/platform/*` avec la session WorkOS. L'API
 * seule décide de l'accès (liste blanche) ; ce relais ne fait que borner le chemin et le corps.
 */
async function relay(request: Request, context: Context): Promise<NextResponse> {
  const { path } = await context.params;
  if (path.length === 0 || path.length > 5 || !path.every((part) => segment.test(part))) {
    return NextResponse.json(
      { code: 'PLATFORM_NOT_FOUND', detail: 'Introuvable.' },
      { status: 404 },
    );
  }
  const body = request.method === 'GET' ? undefined : await request.text();
  if (body !== undefined && body.length > maxBodyBytes) {
    return NextResponse.json(
      { code: 'VALIDATION_FAILED', detail: 'La demande est trop longue.' },
      { status: 422 },
    );
  }
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const response = await apiFetch(`${apiBase}/platform/${path.join('/')}`, {
    method: request.method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body || undefined,
    cache: 'no-store',
  });
  return new NextResponse(await response.text(), {
    status: response.status,
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}

export const GET = relay;
export const POST = relay;
export const PUT = relay;
