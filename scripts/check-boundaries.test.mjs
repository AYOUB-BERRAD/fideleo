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

  it('rejects a relative import that escapes its owning module', () => {
    expect(() =>
      validateImport(
        'apps',
        'business',
        'apps/business',
        'apps/business/app/example.ts',
        '../../api/src/main',
      ),
    ).toThrow('Cross-boundary relative import');
  });

  it('rejects a deep import into package internals', () => {
    expect(() =>
      validateImport(
        'apps',
        'api',
        'apps/api',
        'apps/api/src/example.ts',
        '@fideleo/domain/src/tenancy/tenant',
      ),
    ).toThrow('Package internals import');
  });
});
