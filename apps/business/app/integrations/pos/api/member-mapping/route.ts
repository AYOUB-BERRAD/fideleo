import { ownerApiRequest } from '../../../../caisses/api/owner';

export async function PUT(request: Request) {
  const body = await request.text();
  const ifMatch = request.headers.get('if-match');
  return ownerApiRequest('/business/pos/member-mappings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(ifMatch ? { 'if-match': ifMatch } : {}) },
    body,
  });
}
