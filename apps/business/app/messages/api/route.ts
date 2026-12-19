import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';

/**
 * Message du commerçant sur la carte Wallet (FID-89). Toujours avec la session WorkOS du
 * commerçant : une caisse activée sur le même navigateur n'envoie jamais de message.
 */
function invalid(detail = 'La demande est invalide.'): NextResponse {
  return NextResponse.json({ code: 'VALIDATION_FAILED', detail }, { status: 422 });
}

const messages: Record<string, string> = {
  VALIDATION_FAILED: 'Message invalide : un titre de 40 caractères et un texte de 200 au plus.',
  WALLET_MESSAGE_TOO_SOON: 'Un message est déjà parti cette semaine. Réessayez à la date indiquée.',
  WALLET_MESSAGE_NO_AUDIENCE:
    'Aucun client n’a encore accepté les messages sur sa carte Wallet : rien n’a été envoyé.',
  STAFF_ACCESS_DENIED: 'Réservé au propriétaire, aux managers et au marketing du commerce.',
  STAFF_SCOPE_REQUIRED: 'Réservé aux accès à tous les magasins du commerce.',
};

async function forward(response: Response): Promise<NextResponse> {
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    const code = typeof payload?.code === 'string' ? payload.code : 'UNAVAILABLE';
    return NextResponse.json(
      { code, detail: messages[code] ?? 'Messages indisponibles.' },
      { status: response.status },
    );
  }
  return NextResponse.json(payload, {
    status: response.status,
    headers: { 'cache-control': 'no-store' },
  });
}

export async function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId');
  if (!isUuid(tenantId)) return invalid();
  return forward(await ownerApiRequest(`/tenants/${tenantId}/wallet-messages`));
}

export async function POST(request: Request) {
  const body = await jsonObject(request);
  if (!isUuid(body.tenantId)) return invalid();
  if (typeof body.header !== 'string' || typeof body.body !== 'string') return invalid();
  return forward(
    await ownerApiRequest(`/tenants/${body.tenantId}/wallet-messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ header: body.header, body: body.body }),
    }),
  );
}
