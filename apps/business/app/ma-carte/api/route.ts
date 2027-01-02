import { walletCardDesignRequestSchema } from '@fideleo/contracts';
import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';

/** Apparence de la carte Wallet (FID-114), toujours avec la session WorkOS du commerçant. */
function invalid(): NextResponse {
  return NextResponse.json(
    { code: 'VALIDATION_FAILED', detail: messages.VALIDATION_FAILED },
    { status: 422 },
  );
}

const messages: Record<string, string> = {
  VALIDATION_FAILED: 'Réglages refusés. Vérifie les couleurs et le logo (300 Ko au plus).',
  STAFF_ACCESS_DENIED: 'Réservé au propriétaire et aux managers du commerce.',
  STAFF_SCOPE_REQUIRED: 'Réservé aux accès à tous les magasins du commerce.',
  SESSION_EXPIRED: 'Ta session a expiré. Recharge la page pour te reconnecter.',
};

async function forward(response: Response): Promise<NextResponse> {
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    const code = typeof payload?.code === 'string' ? payload.code : 'UNAVAILABLE';
    return NextResponse.json(
      { code, detail: messages[code] ?? 'Carte indisponible. Réessaie dans un instant.' },
      { status: response.ok ? 503 : response.status },
    );
  }
  return NextResponse.json(payload, { headers: { 'cache-control': 'no-store' } });
}

export async function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId');
  if (!isUuid(tenantId)) return invalid();
  return forward(await ownerApiRequest(`/tenants/${tenantId}/wallet-card-design`));
}

export async function PUT(request: Request) {
  const { tenantId, ...body } = await jsonObject(request);
  const design = walletCardDesignRequestSchema.safeParse(body);
  if (!isUuid(tenantId) || !design.success) return invalid();
  return forward(
    await ownerApiRequest(`/tenants/${tenantId}/wallet-card-design`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(design.data),
    }),
  );
}
