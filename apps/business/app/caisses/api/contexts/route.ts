import { ownerApiRequest } from '../owner';

export function GET() {
  return ownerApiRequest('/business/operation-contexts');
}
