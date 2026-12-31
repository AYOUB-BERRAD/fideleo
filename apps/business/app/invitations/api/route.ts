import { customerContactAttestation, customerContactStatuses } from '@fideleo/contracts';
import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../caisses/api/owner';

/**
 * Liste de clients à inviter (FID-107). Toujours avec la session WorkOS du commerçant : une caisse
 * activée sur le même navigateur ne lit jamais ces numéros.
 */
function invalid(): NextResponse {
  return NextResponse.json(
    { code: 'VALIDATION_FAILED', detail: messages.VALIDATION_FAILED },
    { status: 422 },
  );
}

const messages: Record<string, string> = {
  VALIDATION_FAILED: 'La demande est invalide. Rechargez la page et réessayez.',
  CUSTOMER_IMPORT_DISABLED: 'L’import et les invitations ne sont pas encore ouverts.',
  CUSTOMER_CONTACT_LIMIT_REACHED:
    'Votre liste est pleine : 5 000 contacts au plus. Supprimez les anciens avant d’en ajouter.',
  CUSTOMER_CONTACT_NOT_FOUND: 'Ce contact n’est plus dans votre liste.',
  STAFF_ACCESS_DENIED: 'Réservé au propriétaire et aux managers du commerce.',
  STAFF_SCOPE_REQUIRED: 'Réservé aux accès à tous les magasins du commerce.',
};

async function forward(response: Response): Promise<NextResponse> {
  const headers = { 'cache-control': 'no-store' };
  if (response.status === 204) return NextResponse.json({}, { headers });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.ok && payload)
    return NextResponse.json(payload, { status: response.status, headers });
  const code = typeof payload?.code === 'string' ? payload.code : 'UNAVAILABLE';
  return NextResponse.json(
    { code, detail: messages[code] ?? 'La liste est indisponible. Réessayez dans un instant.' },
    { status: response.ok ? 502 : response.status, headers },
  );
}

const path = (tenantId: string, rest = '') => `/tenants/${tenantId}/customer-contacts${rest}`;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const tenantId = query.get('tenantId');
  const status = customerContactStatuses.find((value) => value === query.get('status'));
  if (!isUuid(tenantId) || !status) return invalid();
  const cursor = query.get('cursor');
  const search = new URLSearchParams({ status, ...(cursor ? { cursor } : {}) });
  return forward(await ownerApiRequest(path(tenantId, `?${search}`)));
}

export async function POST(request: Request) {
  const { tenantId, contacts, attestation } = await jsonObject(request);
  if (!isUuid(tenantId) || !Array.isArray(contacts) || attestation !== true) return invalid();
  return forward(
    await ownerApiRequest(
      path(tenantId, '/imports'),
      json('POST', { attestationVersion: customerContactAttestation.version, contacts }),
    ),
  );
}

export async function PATCH(request: Request) {
  const { tenantId, contactId, status } = await jsonObject(request);
  if (!isUuid(tenantId) || !isUuid(contactId)) return invalid();
  return forward(await ownerApiRequest(path(tenantId, `/${contactId}`), json('PATCH', { status })));
}

/** Un contact, ou toute la liste seulement si `all` est demandé explicitement. */
export async function DELETE(request: Request) {
  const { tenantId, contactId, all } = await jsonObject(request);
  if (!isUuid(tenantId)) return invalid();
  if (contactId === undefined && all === true)
    return forward(await ownerApiRequest(path(tenantId), { method: 'DELETE' }));
  if (!isUuid(contactId)) return invalid();
  return forward(await ownerApiRequest(path(tenantId, `/${contactId}`), { method: 'DELETE' }));
}
