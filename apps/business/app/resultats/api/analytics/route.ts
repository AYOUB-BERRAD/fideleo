import { forwardResults } from '../forward';

export function GET(request: Request) {
  return forwardResults(request, 'results/analytics');
}
