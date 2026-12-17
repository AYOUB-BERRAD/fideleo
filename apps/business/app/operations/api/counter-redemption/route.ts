import { NextResponse } from 'next/server';
import {
  invalidOperationRequest,
  jsonBody,
  operationApiRequest,
  opaqueOperationKey,
  requiredString,
  uuidString,
} from '../proxy';

/** Retrait en caisse avec la carte Wallet et le code de retrait du client (FID-85). */
export async function POST(request: Request) {
  const body = await jsonBody(request);
  const tenantId = uuidString(body, 'tenantId');
  const storeId = uuidString(body, 'storeId');
  const resolutionId = uuidString(body, 'resolutionId');
  const operationKey = opaqueOperationKey(body);
  const withdrawalCode = requiredString(body, 'withdrawalCode');
  if (
    !tenantId ||
    !storeId ||
    !resolutionId ||
    !operationKey ||
    !/^[0-9]{4}$/u.test(withdrawalCode)
  )
    return invalidOperationRequest();
  const response = await operationApiRequest(
    `/tenants/${tenantId}/stores/${storeId}/redemptions/counter`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': operationKey },
      body: JSON.stringify({ resolutionId, withdrawalCode }),
    },
  );
  if (!response.ok) return response;
  const payload = (await response.json()) as Record<string, unknown>;
  // Le poste n'a besoin que du nom de la récompense : jamais le nonce ni les identifiants internes.
  return NextResponse.json({
    redemptionId: payload.redemptionId,
    rewardName: payload.rewardName,
    redemptionState: payload.redemptionState,
  });
}
