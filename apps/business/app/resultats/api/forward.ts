import { NextResponse } from 'next/server';
import { isUuid, ownerApiRequest } from '../../caisses/api/owner';

/** Résultats du commerce (FID-87, FID-61), toujours avec la session WorkOS, jamais avec une caisse. */
const day = /^\d{4}-\d{2}-\d{2}$/u;

export async function forwardResults(request: Request, resource: 'results' | 'results/analytics') {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get('tenantId');
  const storeId = url.searchParams.get('storeId');
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  if (
    !isUuid(tenantId) ||
    (storeId !== null && !isUuid(storeId)) ||
    !day.test(from) ||
    !day.test(to)
  )
    return NextResponse.json(
      { code: 'VALIDATION_FAILED', detail: 'La période demandée est invalide.' },
      { status: 422 },
    );
  const query = new URLSearchParams({ from, to, ...(storeId ? { storeId } : {}) });
  return ownerApiRequest(`/tenants/${tenantId}/${resource}?${query.toString()}`);
}
