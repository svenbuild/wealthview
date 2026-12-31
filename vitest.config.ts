import { defineConfig } from 'vitest/config';
import { coinLogoCatalog } from './web/coinLogos.ts';

// A test that renders the whole app (web) or hashes with the real scrypt cost (server) takes up to 2 s alone. With the
// suite on every core and other work on the PC it can take several times that, so a test gets 15 s instead of 5 s.
// Races are fixed in the tests themselves (testing.tsx: chartsDrawn, enabledButton, advanceUntilCalls).
const TEST_TIMEOUT_MS = 15_000;

export default defineConfig({
  test: {
    testTimeout: TEST_TIMEOUT_MS,
    projects: [
      { test: { name: 'shared', root: './shared', environment: 'node', include: ['src/**/*.test.ts'] } },
      { test: { name: 'server', root: './server', environment: 'node', include: ['src/**/*.test.ts'], globalSetup: ['./src/testDataDir.ts'] } },
      {
        define: { __COIN_LOGOS__: JSON.stringify(coinLogoCatalog()) },
        test: {
          name: 'web',
          root: './web',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}'],
          setupFiles: ['./src/test/setup.ts'],
        },
      },
    ],
  },
});
