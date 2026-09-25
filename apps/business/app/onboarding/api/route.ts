import { operationApiRequest } from '../../operations/api/proxy';

export function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId') ?? '';
  return operationApiRequest('/business/onboarding', { headers: { 'x-tenant-id': tenantId } });
}

export async function POST(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId') ?? '';
  return operationApiRequest('/business/onboarding', {
    method: 'POST',
    headers: { 'x-tenant-id': tenantId, 'content-type': 'application/json' },
    body: await request.text(),
  });
}
