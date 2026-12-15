import { invalidTerminalRequest, isUuid, jsonObject, ownerApiRequest } from './owner';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get('tenantId');
  const storeId = url.searchParams.get('storeId');
  if (!isUuid(tenantId) || !isUuid(storeId)) return invalidTerminalRequest();
  return ownerApiRequest(`/tenants/${tenantId}/stores/${storeId}/terminals`);
}

export async function POST(request: Request) {
  const body = await jsonObject(request);
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!isUuid(body.tenantId) || !isUuid(body.storeId) || label.length < 1 || label.length > 60)
    return invalidTerminalRequest();
  return ownerApiRequest(`/tenants/${body.tenantId}/stores/${body.storeId}/terminals`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label }),
  });
}
