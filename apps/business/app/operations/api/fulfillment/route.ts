import {
  invalidOperationRequest,
  jsonBody,
  operationApiRequest,
  requiredString,
  uuidString,
} from '../proxy';

export async function POST(request: Request) {
  const body = await jsonBody(request);
  const tenantId = uuidString(body, 'tenantId');
  const storeId = uuidString(body, 'storeId');
  if (!tenantId || !storeId) return invalidOperationRequest();
  return operationApiRequest(`/tenants/${tenantId}/stores/${storeId}/redemptions/fulfillment`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': requiredString(body, 'operationKey'),
    },
    body: JSON.stringify({ nonce: requiredString(body, 'nonce') }),
  });
}
