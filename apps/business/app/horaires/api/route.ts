import { weeklyHoursSchema, type WeeklyHours } from '@fideleo/contracts';
import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';

/**
 * Horaires d'un magasin (FID-99). Toujours avec la session WorkOS du commerçant, jamais avec
 * l'identifiant d'une caisse activée sur le même navigateur.
 */
interface StorePayload {
  hours?: WeeklyHours;
  code?: string;
}

const messages: Record<string, string> = {
  STORE_VERSION_CONFLICT:
    'Les horaires viennent d’être modifiés ailleurs. Rechargez la page avant de recommencer.',
  STORE_NOT_FOUND: 'Magasin introuvable.',
  TENANT_NOT_OPERATIONAL: 'Le commerce est suspendu.',
};

function invalid(): NextResponse {
  return NextResponse.json(
    { code: 'VALIDATION_FAILED', detail: 'Ces horaires ne sont pas valides.' },
    { status: 422 },
  );
}

async function answer(response: NextResponse, fallback: string): Promise<NextResponse> {
  const payload = (await response.json().catch(() => null)) as StorePayload | null;
  const etag = response.headers.get('etag');
  if (!response.ok || !payload?.hours || !etag) {
    const code = payload?.code ?? 'UNAVAILABLE';
    return NextResponse.json(
      { code, detail: messages[code] ?? fallback },
      { status: response.ok ? 503 : response.status },
    );
  }
  return NextResponse.json(
    { hours: payload.hours, version: etag },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get('tenantId');
  const storeId = url.searchParams.get('storeId');
  if (!isUuid(tenantId) || !isUuid(storeId)) return invalid();
  return answer(
    await ownerApiRequest(`/tenants/${tenantId}/stores/${storeId}`),
    'Magasin indisponible.',
  );
}

export async function PUT(request: Request) {
  const { tenantId, storeId, hours, version } = await jsonObject(request);
  const parsed = weeklyHoursSchema.safeParse(hours);
  if (
    !isUuid(tenantId) ||
    !isUuid(storeId) ||
    !parsed.success ||
    typeof version !== 'string' ||
    !/^"\d{1,19}"$/u.test(version)
  )
    return invalid();
  // La version lue à l'écran protège contre l'écrasement d'une modification faite ailleurs.
  return answer(
    await ownerApiRequest(`/tenants/${tenantId}/stores/${storeId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': version },
      body: JSON.stringify({ hours: parsed.data }),
    }),
    'Enregistrement impossible.',
  );
}
