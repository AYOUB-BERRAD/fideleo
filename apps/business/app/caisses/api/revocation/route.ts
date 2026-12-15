import { invalidTerminalRequest, isUuid, jsonObject, ownerApiRequest } from '../owner';

export async function POST(request: Request) {
  const body = await jsonObject(request);
  if (!isUuid(body.tenantId) || !isUuid(body.terminalId)) return invalidTerminalRequest();
  return ownerApiRequest(
    `/tenants/${body.tenantId}/store-terminals/${body.terminalId}/revocation`,
    {
      method: 'POST',
    },
  );
}
