import { problemDetailSchema } from '@fideleo/contracts';
import { describe, expect, it } from 'vitest';
import { problem } from './problem';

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
});
