import { ownerApiRequest } from '../../../../caisses/api/owner';

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const tenantId = query.get('tenantId') ?? '';
  const connectionId = query.get('connectionId') ?? '';
  return ownerApiRequest(
    `/business/pos/connections/${encodeURIComponent(connectionId)}?tenantId=${encodeURIComponent(tenantId)}`,
  );
}
