import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e', workers: 2, fullyParallel: true,
  // the computers that run the checks can be several times slower
  timeout: process.env.CI ? 150_000 : 60_000, expect: { timeout: process.env.CI ? 20_000 : 5_000 },
  // one that passes only the second time is still listed, as flaky
  retries: process.env.CI ? 1 : 0, reporter: [['list']], outputDir: 'test-results', use: { trace: 'retain-on-failure' },
})
