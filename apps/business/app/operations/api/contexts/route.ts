import { operationApiRequest } from '../proxy';

export async function GET() {
  return operationApiRequest('/business/operation-contexts');
}
