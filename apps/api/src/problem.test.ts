import { directorySearchSchema, problemDetailSchema } from '@fideleo/contracts';
import { describe, expect, it } from 'vitest';
import { asValidationErrors, problem } from './problem';

describe('API problem handler contract', () => {
  it('builds a response accepted by the shared schema', () => {
    const exception = problem(
      412,
      'STORE_VERSION_CONFLICT',
      'Store version conflict',
      'The supplied store version is stale.',
      '16abaf83-7a7f-4f1e-a0c4-a09647360eca',
    );

    expect(problemDetailSchema.parse(exception.problem)).toEqual(exception.problem);
  });

  it('refuses a stable code under an undeclared HTTP status', () => {
    expect(() =>
      problem(
        409,
        'VALIDATION_FAILED',
        'Validation failed',
        'Invalid request.',
        '16abaf83-7a7f-4f1e-a0c4-a09647360eca',
      ),
    ).toThrow('HTTP status is not declared for VALIDATION_FAILED');
  });

  it('keeps the validation error codes published before Zod 4', () => {
    const result = directorySearchSchema.safeParse({
      tenantId: 'nope',
      category: 'FOOD_TRUCK',
      nearby: { latitude: 0, longitude: 0, radiusKm: 0, consent: false },
      extra: 1,
    });
    expect(result.success).toBe(false);
    expect(asValidationErrors(result.error)).toEqual([
      { path: 'category', code: 'INVALID_ENUM_VALUE' },
      { path: 'tenantId', code: 'INVALID_STRING' },
      { path: 'nearby.radiusKm', code: 'TOO_SMALL' },
      { path: 'nearby.consent', code: 'INVALID_LITERAL' },
      { path: '$', code: 'UNRECOGNIZED_KEYS' },
    ]);
  });
});
