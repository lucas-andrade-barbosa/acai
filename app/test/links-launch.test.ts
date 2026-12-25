import { expect, it, vi } from 'vitest'
import { linksContract } from '@shared/contracts/links'
import { defineModule } from '@main/core/module'
import links from '@main/modules/links'
import { testHost } from './helpers'

const listeners = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
vi.mock('electron', () => ({
  app: { on: (event: string, f: (...args: unknown[]) => void) => { listeners.set(event, f) }, setAsDefaultProtocolClient: vi.fn(), isPackaged: false },
  BrowserWindow: class {}, dialog: {}, nativeTheme: {}, screen: {},
}))

it('keeps a link macOS sends before the app is ready, and follows it once the window can hear', async () => {
  const preventDefault = vi.fn()
  // nothing has started: this is all there is when a link opens the app
  listeners.get('open-url')!({ preventDefault }, 'acai://settings/about')
  expect(preventDefault).toHaveBeenCalled()
  const shown: (string | undefined)[] = []
  const desktop = defineModule({ id: 'desktop', setup: (ctx) => ctx.provide('desktop', { show: (path?: string) => { shown.push(path) } } as never) })
  const t = testHost([desktop, links])
  try {
    await t.host.start()
    expect(shown).toEqual([])
    await t.client(linksContract).ready()
    await vi.waitFor(() => expect(shown).toEqual(['/settings/about']))
  } finally { await t.dispose() }
})
