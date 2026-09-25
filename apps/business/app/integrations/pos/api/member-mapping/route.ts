import { operationApiRequest } from '../../../../operations/api/proxy';

export async function PUT(request: Request) {
  const body = await request.text();
  const ifMatch = request.headers.get('if-match');
  return operationApiRequest('/business/pos/member-mappings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(ifMatch ? { 'if-match': ifMatch } : {}) },
    body,
  });
}
