import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { isUuid, jsonObject, ownerApiRequest } from '../../../caisses/api/owner';

/**
 * Annulation d'un gain saisi par erreur (FID-104), toujours avec la session WorkOS du propriétaire
 * ou du manager : une caisse activée sur le même navigateur n'a pas ce droit.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const query = new URL(request.url).searchParams;
  const tenantId = query.get('tenantId');
  const membershipId = query.get('membershipId');
  if (!isUuid(tenantId) || !isUuid(membershipId)) return invalid();
  return ownerApiRequest(`/business/memberships/${membershipId}/activities`, {
    headers: { 'x-tenant-id': tenantId },
  });
}

export async function POST(request: Request): Promise<NextResponse> {
  const { tenantId, activityId, quantity, reason } = await jsonObject(request);
  if (
    !isUuid(tenantId) ||
    !isUuid(activityId) ||
    typeof quantity !== 'string' ||
    !/^[1-9][0-9]{0,18}$/u.test(quantity) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.trim().length > 500
  )
    return invalid();
  return ownerApiRequest('/business/loyalty-adjustments', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-tenant-id': tenantId,
      'idempotency-key': randomUUID(),
    },
    body: JSON.stringify({
      activityId,
      kind: 'CORRECTION',
      // Une seule annulation par gain : un double clic ou une réponse perdue ne débite pas deux fois.
      sourceRef: `business-correction:${activityId.toLowerCase()}`,
      quantity,
      reason: reason.trim(),
    }),
  });
}

function invalid(): NextResponse {
  return NextResponse.json(
    { code: 'VALIDATION_FAILED', detail: 'La demande d’annulation est invalide.' },
    { status: 422 },
  );
}
