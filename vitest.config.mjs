import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**'],
    // PostgreSQL integration suites deliberately open 12-client concurrency pools.
    // Bound file-level parallelism so the local/CI PostgreSQL 18 role slots remain available.
    maxWorkers: 4,
  },
});
