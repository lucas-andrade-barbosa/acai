import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['test/**/*.test.ts'], environment: 'node', maxWorkers: process.env.CI ? undefined : 4, testTimeout: process.env.CI ? 60_000 : 20_000, hookTimeout: process.env.CI ? 60_000 : 10_000 } })
