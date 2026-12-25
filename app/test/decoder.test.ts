import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Decoder } from '@main/modules/transcribe/decoder'

/** Hidden windows that load when the test says so. Like the real ones, they refuse to be used once they are destroyed. */
const fake = vi.hoisted(() => ({ windows: [] as { page: { emit(name: string): boolean }; asked: number; isDestroyed(): boolean }[] }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class BrowserWindow extends EventEmitter {
    asked = 0
    private gone = false
    page = Object.assign(new EventEmitter(), { id: 1, executeJavaScript: async () => { this.asked++; return null } })
    constructor() { super(); fake.windows.push(this) }
    get webContents() { if (this.gone) throw new TypeError('Object has been destroyed'); return this.page }
    async loadFile() {}
    isDestroyed() { return this.gone }
    destroy() { if (!this.gone) { this.gone = true; this.emit('closed') } }
  }
  return { BrowserWindow, session: { fromPartition: () => ({}) }, app: {}, nativeTheme: {}, screen: {} }
})

let dir: string, file: string
beforeEach(() => { fake.windows.length = 0; dir = mkdtempSync(join(tmpdir(), 'acai-decoder-')); file = join(dir, 'reunião.wav'); writeFileSync(file, 'sound') })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const opened = () => vi.waitFor(() => { expect(fake.windows).toHaveLength(1); return fake.windows[0]! })

describe('the hidden page that reads a file', () => {
  it('reads once its page has loaded, and is gone afterwards', async () => {
    const read = new Decoder().decode(file), win = await opened()
    win.page.emit('did-finish-load')
    expect(await read).toEqual(new Int16Array(0))
    expect([win.asked, win.isDestroyed()]).toEqual([1, true])
  })
  it('lets its page finish loading after it was stopped, as happens when the app quits just then', async () => {
    for (const how of ['cancelled', 'closed'] as const) {
      fake.windows.length = 0
      const decoder = new Decoder(), stop = new AbortController(), read = decoder.decode(file, stop.signal).catch((e: unknown) => e), win = await opened()
      if (how === 'cancelled') stop.abort()
      else decoder.close()
      expect(await read).toBeInstanceOf(Error)
      expect(win.isDestroyed()).toBe(true)
      // an error thrown here has nobody to catch it: Electron shows it in a box and the app waits for the answer
      expect(() => win.page.emit('did-finish-load')).not.toThrow()
      expect(win.asked).toBe(0)
    }
  })
  it('opens no window when it is stopped while the file is being opened', async () => {
    const stop = new AbortController(), read = new Decoder().decode(file, stop.signal).catch((e: unknown) => e)
    await Promise.resolve(); await Promise.resolve()
    stop.abort()
    expect(await Promise.race([read, opened()])).toMatchObject({ name: 'AbortError' })
    expect(fake.windows).toHaveLength(0)
  })
})
