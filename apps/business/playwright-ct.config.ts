import path from 'node:path';
import { defineConfig, devices } from '@playwright/experimental-ct-react';

export default defineConfig({
  testDir: './browser-tests',
  fullyParallel: false,
  use: {
    ...devices['Desktop Chrome'],
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } }
      : {}),
    ctViteConfig: {
      plugins: [
        {
          name: 'reward-actions-browser-fixture',
          enforce: 'pre',
          resolveId(source, importer) {
            if (source === './actions' && importer?.endsWith('/app/rewards/reward-forms.tsx')) {
              return path.resolve(__dirname, 'browser-tests/reward-actions.stub.ts');
            }
            return null;
          },
        },
      ],
    },
  },
});
