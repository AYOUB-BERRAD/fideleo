import { withAuth } from '@workos-inc/authkit-nextjs';
import { NextResponse } from 'next/server';
import { apiFetch } from '../../_lib/api-fetch';

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

/**
 * Gestion des caisses par le propriétaire (FID-80) : toujours avec sa session WorkOS, jamais avec
 * l'identifiant d'une caisse éventuellement activée sur le même navigateur.
 */
export async function ownerApiRequest(path: string, init: RequestInit = {}): Promise<NextResponse> {
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const response = await apiFetch(`${apiBase}${path}`, {
    ...init,
    headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  });
  // Une réponse 204 n'accepte aucun corps, même vide.
  return new NextResponse(response.status === 204 ? null : await response.text(), {
    status: response.status,
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
      ...(response.headers.get('etag') ? { etag: response.headers.get('etag')! } : {}),
    },
  });
}

export function invalidTerminalRequest(): NextResponse {
  return NextResponse.json(
    { code: 'VALIDATION_FAILED', detail: 'La demande de caisse est invalide.' },
    { status: 422 },
  );
}

export async function jsonObject(request: Request): Promise<Record<string, unknown>> {
  const value = (await request.json().catch(() => null)) as unknown;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
