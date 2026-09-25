import { operationApiRequest } from '../../../../operations/api/proxy';

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const tenantId = query.get('tenantId') ?? '';
  const connectionId = query.get('connectionId') ?? '';
  return operationApiRequest(
    `/business/pos/connections/${encodeURIComponent(connectionId)}?tenantId=${encodeURIComponent(tenantId)}`,
  );
}
