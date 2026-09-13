import { describe, expect, it } from 'vitest';
import { validateImport } from './check-boundaries.mjs';

describe('workspace import boundaries', () => {
  it('rejects infrastructure in the pure domain', () => {
    expect(() =>
      validateImport(
        'packages',
        'domain',
        'packages/domain',
        'packages/domain/src/example.ts',
        'pg',
      ),
    ).toThrow('Infrastructure dependency inside pure domain');
  });

  it('rejects an app importing a forbidden workspace package', () => {
    expect(() =>
      validateImport(
        'apps',
        'business',
        'apps/business',
        'apps/business/app/example.ts',
        '@fideleo/database',
      ),
    ).toThrow('Forbidden business -> database import');
  });
});
