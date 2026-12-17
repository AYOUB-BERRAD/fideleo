import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';

/**
 * Lien d'avis Google d'un magasin (FID-86). Toujours avec la session WorkOS du commerçant :
 * une caisse activée sur le même navigateur ne modifie jamais un magasin.
 */
function invalid(detail = 'La demande est invalide.'): NextResponse {
  return NextResponse.json({ code: 'VALIDATION_FAILED', detail }, { status: 422 });
}

const messages: Record<string, string> = {
  STORE_INVALID:
    'Ce lien n’est pas un lien Google. Copiez le lien « Demander des avis » de votre fiche Google.',
  STORE_VERSION_CONFLICT: 'Le magasin vient d’être modifié. Réessayez.',
  STORE_NOT_FOUND: 'Magasin introuvable.',
  TENANT_NOT_OPERATIONAL: 'Le commerce est suspendu.',
};

async function readStore(tenantId: string, storeId: string) {
  const response = await ownerApiRequest(`/tenants/${tenantId}/stores/${storeId}`);
  const payload = (await response.json().catch(() => null)) as {
    googleReviewUrl?: string | null;
    code?: string;
  } | null;
  return { response, payload };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get('tenantId');
  const storeId = url.searchParams.get('storeId');
  if (!isUuid(tenantId) || !isUuid(storeId)) return invalid();
  const { response, payload } = await readStore(tenantId, storeId);
  if (!response.ok || !payload)
    return NextResponse.json(
      { code: payload?.code ?? 'UNAVAILABLE', detail: 'Magasin indisponible.' },
      { status: response.status },
    );
  return NextResponse.json(
    { googleReviewUrl: payload.googleReviewUrl ?? null },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function PUT(request: Request) {
  const body = await jsonObject(request);
  const link = body.googleReviewUrl;
  if (!isUuid(body.tenantId) || !isUuid(body.storeId)) return invalid();
  if (link !== null && (typeof link !== 'string' || link.length > 500))
    return invalid('Le lien doit faire au plus 500 caractères.');
  const value = typeof link === 'string' && link.trim().length > 0 ? link.trim() : null;

  // Version courante lue juste avant : seul le lien change, les autres réglages restent tels quels.
  const current = await readStore(body.tenantId, body.storeId);
  const etag = current.response.headers.get('etag');
  if (!current.response.ok || !etag)
    return NextResponse.json(
      { code: current.payload?.code ?? 'UNAVAILABLE', detail: 'Magasin indisponible.' },
      { status: current.response.ok ? 503 : current.response.status },
    );
  const response = await ownerApiRequest(`/tenants/${body.tenantId}/stores/${body.storeId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify({ googleReviewUrl: value }),
  });
  const payload = (await response.json().catch(() => null)) as {
    googleReviewUrl?: string | null;
    code?: string;
  } | null;
  if (!response.ok || !payload) {
    const code = payload?.code ?? 'UNAVAILABLE';
    return NextResponse.json(
      { code, detail: messages[code] ?? 'Enregistrement impossible.' },
      { status: response.status },
    );
  }
  return NextResponse.json({ googleReviewUrl: payload.googleReviewUrl ?? null });
}
