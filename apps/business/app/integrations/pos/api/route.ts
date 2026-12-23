import { ownerApiRequest } from '../../../caisses/api/owner';

export async function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId') ?? '';
  return ownerApiRequest(`/business/pos/connections?tenantId=${encodeURIComponent(tenantId)}`);
}
