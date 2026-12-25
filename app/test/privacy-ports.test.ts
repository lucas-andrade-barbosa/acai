import { describe, expect, it, vi } from 'vitest'
import type { Ctx } from '@main/core/module'
import { electronPorts } from '@main/modules/privacy'

const seen = vi.hoisted(() => ({ power: new Map<string, () => void>(), words: ['Açaí', 'cupuaçu'], cleared: 0 }))
vi.mock('electron', () => ({
  app: {}, BrowserWindow: class {}, dialog: {}, shell: {}, nativeTheme: {}, screen: {},
  powerMonitor: { on: (event: string, fn: () => void) => { seen.power.set(event, fn) }, off: (event: string) => { seen.power.delete(event) } },
  session: {
    defaultSession: {
      clearStorageData: async () => { seen.cleared++ }, clearCache: async () => {},
      listWordsInSpellCheckerDictionary: async () => [...seen.words],
      removeWordFromSpellCheckerDictionary: (word: string) => { seen.words.splice(seen.words.indexOf(word), 1) },
    },
  },
}))

const ports = () => electronPorts({ fake: true } as Ctx)

describe('privacy on this computer', () => {
  it('hears both the Windows lock screen and the computer going to sleep, until told to stop', () => {
    const fn = vi.fn()
    const off = ports().onScreenLock(fn)
    seen.power.get('lock-screen')!()
    seen.power.get('suspend')!()
    expect(fn).toHaveBeenCalledTimes(2)
    off()
    expect(seen.power.size).toBe(0)
  })

  it('forgets the words added to the spell checker', async () => {
    await ports().clearWebData()
    expect(seen.words).toEqual([])
    expect(seen.cleared).toBe(1)
  })
})
