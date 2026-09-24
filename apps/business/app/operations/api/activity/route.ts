import { jsonBody, operationApiRequest, requiredString } from '../proxy';

export async function POST(request: Request) {
  const body = await jsonBody(request);
  const tenantId = requiredString(body, 'tenantId');
  const operationKey = requiredString(body, 'operationKey');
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
      membershipId: requiredString(body, 'membershipId'),
      storeId: requiredString(body, 'storeId'),
      occurredAt: new Date().toISOString(),
    }),
  });
}
