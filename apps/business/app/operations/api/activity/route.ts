import {
  invalidOperationRequest,
  isoInstantString,
  jsonBody,
  opaqueOperationKey,
  operationApiRequest,
  uuidString,
} from '../proxy';

export async function POST(request: Request) {
  const body = await jsonBody(request);
  const tenantId = uuidString(body, 'tenantId');
  const storeId = uuidString(body, 'storeId');
  const membershipId = uuidString(body, 'membershipId');
  const operationKey = opaqueOperationKey(body);
  const occurredAt = isoInstantString(body, 'occurredAt');
  if (!tenantId || !storeId || !membershipId || !operationKey || !occurredAt) {
    return invalidOperationRequest();
  }
  return operationApiRequest('/business/activities', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': operationKey,
      'x-tenant-id': tenantId,
    },
    body: JSON.stringify({
      source: 'STAFF',
      kind: 'VISIT',
      sourceRef: `staff-operation:${operationKey}`,
      membershipId,
      storeId,
      occurredAt,
    }),
  });
}
