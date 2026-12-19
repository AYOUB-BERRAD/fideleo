import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';

/**
 * Relances Wallet automatiques du commerce (FID-88). Toujours avec la session WorkOS du
 * commerçant : une caisse activée sur le même navigateur ne change jamais ces réglages.
 */
function invalid(detail = 'La demande est invalide.'): NextResponse {
  return NextResponse.json({ code: 'VALIDATION_FAILED', detail }, { status: 422 });
}

const messages: Record<string, string> = {
  VALIDATION_FAILED: 'Réglages invalides : le délai d’absence va de 14 à 180 jours.',
  STAFF_ACCESS_DENIED: 'Réservé au propriétaire, aux managers et au marketing du commerce.',
  STAFF_SCOPE_REQUIRED: 'Réservé aux accès à tous les magasins du commerce.',
};

async function forward(response: Response): Promise<NextResponse> {
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    const code = typeof payload?.code === 'string' ? payload.code : 'UNAVAILABLE';
    return NextResponse.json(
      { code, detail: messages[code] ?? 'Relances indisponibles.' },
      { status: response.status },
    );
  }
  return NextResponse.json(payload, { headers: { 'cache-control': 'no-store' } });
}

export async function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId');
  if (!isUuid(tenantId)) return invalid();
  return forward(await ownerApiRequest(`/tenants/${tenantId}/wallet-reminders`));
}

export async function PUT(request: Request) {
  const body = await jsonObject(request);
  if (!isUuid(body.tenantId)) return invalid();
  const settings = {
    welcomeEnabled: body.welcomeEnabled,
    rewardReadyEnabled: body.rewardReadyEnabled,
    winbackEnabled: body.winbackEnabled,
    winbackDays: body.winbackDays,
    birthdayEnabled: body.birthdayEnabled,
  };
  if (
    typeof settings.welcomeEnabled !== 'boolean' ||
    typeof settings.rewardReadyEnabled !== 'boolean' ||
    typeof settings.winbackEnabled !== 'boolean' ||
    typeof settings.winbackDays !== 'number' ||
    typeof settings.birthdayEnabled !== 'boolean'
  )
    return invalid();
  return forward(
    await ownerApiRequest(`/tenants/${body.tenantId}/wallet-reminders`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settings),
    }),
  );
}
