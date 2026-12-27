import { withAuth } from '@workos-inc/authkit-nextjs';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { isTerminalCredential, TERMINAL_COOKIE } from '../../caisse/_lib/terminal';
import { apiFetch } from '../../_lib/api-fetch';

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

export async function operationApiRequest(
  path: string,
  init: RequestInit = {},
): Promise<NextResponse> {
  // FID-80 : un appareil activé comme caisse parle à l'API avec son identifiant `fdt_…`.
  const terminal = (await cookies()).get(TERMINAL_COOKIE)?.value;
  const accessToken = isTerminalCredential(terminal)
    ? terminal
    : (await withAuth({ ensureSignedIn: true })).accessToken;
  const response = await apiFetch(`${apiBase}${path}`, {
    ...init,
    headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  });
  return new NextResponse(await response.text(), {
    status: response.status,
    headers: {
      'content-type': response.headers.get('content-type') ?? 'application/json',
      ...(response.headers.get('etag') ? { etag: response.headers.get('etag')! } : {}),
    },
  });
}

export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const value = (await request.json().catch(() => null)) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === 'string' ? value : '';
}

export function uuidString(body: Record<string, unknown>, key: string): string | null {
  const value = requiredString(body, key);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
    ? value
    : null;
}

export function opaqueOperationKey(body: Record<string, unknown>): string | null {
  const value = requiredString(body, 'operationKey');
  return value && value.length <= 120 && value.trim() === value && !/\p{Cc}/u.test(value)
    ? value
    : null;
}

export function isoInstantString(body: Record<string, unknown>, key: string): string | null {
  const value = requiredString(body, key);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value ? value : null;
}

export function invalidOperationRequest(): NextResponse {
  return NextResponse.json(
    {
      type: 'about:blank',
      title: 'Request validation failed',
      status: 422,
      code: 'VALIDATION_FAILED',
      detail: 'The operation workstation request is invalid.',
    },
    { status: 422 },
  );
}
