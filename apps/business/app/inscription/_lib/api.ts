import { withAuth } from '@workos-inc/authkit-nextjs';
import { apiFetch } from '../../_lib/api-fetch';

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

export interface ApiResult<T> {
  status: number;
  ok: boolean;
  body: T;
  etag: string;
}

export interface ProblemBody {
  code?: string;
  detail?: string;
}

/**
 * Appel API de l'inscription (FID-81) : toujours avec la session WorkOS de la personne qui
 * s'inscrit, jamais avec l'identifiant d'une caisse activée sur le même navigateur.
 */
export async function signupApi<T>(
  path: string,
  init: { method?: string; tenantId?: string; ifMatch?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const response = await apiFetch(`${apiBase}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(init.tenantId ? { 'x-tenant-id': init.tenantId } : {}),
      ...(init.ifMatch ? { 'if-match': init.ifMatch } : {}),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as T;
  return {
    status: response.status,
    ok: response.ok,
    body,
    etag: response.headers.get('etag') ?? '',
  };
}
