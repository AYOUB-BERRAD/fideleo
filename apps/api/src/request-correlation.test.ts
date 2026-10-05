import { describe, expect, it } from 'vitest';
import { resolveCorrelationHeaders } from './request-correlation';

describe('request correlation', () => {
  it('preserves valid opaque UUIDs', () => {
    expect(
      resolveCorrelationHeaders({
        'x-request-id': 'f3657777-9940-4594-afde-fb8be282a276',
        'x-correlation-id': '8bf9dfd5-7e39-4e74-bc1d-13705098b92e',
      }),
    ).toEqual({
      requestId: 'f3657777-9940-4594-afde-fb8be282a276',
      correlationId: '8bf9dfd5-7e39-4e74-bc1d-13705098b92e',
    });
  });

  it('replaces untrusted values and defaults correlation to the generated request ID', () => {
    const resolved = resolveCorrelationHeaders({
      'x-request-id': 'customer@example.test',
      'x-correlation-id': ['secret', 'second-secret'],
    });
    expect(resolved.requestId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(resolved.correlationId).toBe(resolved.requestId);
    expect(JSON.stringify(resolved)).not.toContain('customer@example.test');
    expect(JSON.stringify(resolved)).not.toContain('secret');
  });
});
