import { operationApiRequest } from '../../../operations/api/proxy';

export async function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get('tenantId') ?? '';
  return operationApiRequest(`/business/pos/connections?tenantId=${encodeURIComponent(tenantId)}`);
}
