import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@fideleo/ui-native': fileURLToPath(
        new URL('./packages/ui-native/src/index.tsx', import.meta.url),
      ),
      'react-native': fileURLToPath(
        new URL('./apps/customer/src/react-native-test-stub.ts', import.meta.url),
      ),
    },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**', '**/browser-tests/**'],
    // PostgreSQL worker primitives claim globally and several integration suites deliberately
    // inject future clocks. Keep files isolated from each other; concurrency proofs still use
    // independent clients and pools inside each suite.
    maxWorkers: 1,
  },
});
