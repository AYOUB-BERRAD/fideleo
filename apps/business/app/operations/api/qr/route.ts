import { jsonBody, operationApiRequest, requiredString } from '../proxy';

export async function POST(request: Request) {
  const body = await jsonBody(request);
  return operationApiRequest('/business/qr-resolutions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tenantId: requiredString(body, 'tenantId'),
      storeId: requiredString(body, 'storeId'),
      token: requiredString(body, 'token'),
    }),
  });
}
