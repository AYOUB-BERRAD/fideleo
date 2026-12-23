import { ownerApiRequest } from '../../caisses/api/owner';

export function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId') ?? '';
  return ownerApiRequest('/business/onboarding', { headers: { 'x-tenant-id': tenantId } });
}

export async function POST(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId') ?? '';
  return ownerApiRequest('/business/onboarding', {
    method: 'POST',
    headers: { 'x-tenant-id': tenantId, 'content-type': 'application/json' },
    body: await request.text(),
  });
}
