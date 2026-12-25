import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { publisherFrom } from './publisher.config'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    define: { __ACAI_PUBLISHER__: JSON.stringify(publisherFrom(process.env)) },
    resolve: { alias: { ...shared, '@main': resolve('src/main') } },
    // the app is an entry of its own, beside the one that starts it: what both use then goes to a third file, and neither waits for the other
    // all in one folder, from which the code finds the preloads and pages beside it
    build: { rollupOptions: { input: { index: resolve('src/main/start.ts'), app: resolve('src/main/index.ts') }, output: { chunkFileNames: '[name]-[hash].js' } } },
  },
  preload: {
    resolve: { alias: shared },
    // a sandboxed preload must be CommonJS
    build: { rollupOptions: { input: { index: resolve('src/preload/index.ts'), decode: resolve('src/preload/decode.ts'), reader: resolve('src/preload/reader.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias: { ...shared, '@ui': resolve('src/renderer/src/ui'), '@app': resolve('src/renderer/src') } },
    // the other pages read files that come from outside, and have nothing of the app
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html'), decode: resolve('src/renderer/decode.html'), reader: resolve('src/renderer/reader.html') } } },
    plugins: [react(), tailwindcss()],
  },
})
