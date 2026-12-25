import { basename, resolve } from 'node:path'
import { build } from 'rolldown'
import { defineConfig, type Plugin } from 'vitest/config'

const alias = {
  '@shared': resolve('src/shared'), '@main': resolve('src/main'),
  '@ui': resolve('src/renderer/src/ui'), '@app': resolve('src/renderer/src'),
}

/** electron-vite's `?modulePath` (a worker's built file), for tests: builds the worker and gives its path. */
function modulePath(): Plugin {
  const mark = '\0module-path:'
  return {
    name: 'module-path', enforce: 'pre',
    async resolveId(id, importer) {
      if (!id.endsWith('?modulePath')) return null
      const found = await this.resolve(id.slice(0, -'?modulePath'.length), importer)
      return found && `${mark}${found.id}`
    },
    async load(id) {
      if (!id.startsWith(mark)) return null
      const input = id.slice(mark.length)
      const file = resolve('node_modules/.cache/test-workers', `${process.pid}-${basename(input, '.ts')}.mjs`)
      await build({ input, platform: 'node', resolve: { alias }, output: { file, format: 'esm' }, logLevel: 'silent' })
      return `export default ${JSON.stringify(file)}`
    },
  }
}

export default defineConfig({
  plugins: [modulePath()],
  resolve: { alias },
  test: { include: ['test/**/*.test.{ts,tsx}'], environment: 'node', maxWorkers: process.env.CI ? undefined : 4, testTimeout: process.env.CI ? 60_000 : 20_000, hookTimeout: process.env.CI ? 60_000 : 10_000 },
})
