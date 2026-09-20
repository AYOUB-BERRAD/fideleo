import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      'react-native': fileURLToPath(
        new URL('./apps/customer/src/react-native-test-stub.ts', import.meta.url),
      ),
    },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**', '**/browser-tests/**'],
    // PostgreSQL integration suites deliberately open 12-client concurrency pools.
    // Bound file-level parallelism so the local/CI PostgreSQL 18 role slots remain available.
    maxWorkers: 4,
  },
});
