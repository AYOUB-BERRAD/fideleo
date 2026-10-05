import { randomUUID } from 'node:crypto';
import { isUuid } from './problem';

type HeaderValue = string | string[] | undefined;

const validHeader = (value: HeaderValue): string | undefined =>
  typeof value === 'string' && isUuid(value) ? value : undefined;

export function resolveCorrelationHeaders(headers: {
  'x-request-id'?: HeaderValue;
  'x-correlation-id'?: HeaderValue;
}): { requestId: string; correlationId: string } {
  const requestId = validHeader(headers['x-request-id']) ?? randomUUID();
  return {
    requestId,
    correlationId: validHeader(headers['x-correlation-id']) ?? requestId,
  };
}
