import { beforeEach, expect, it, vi } from 'vitest'

type Said = { key: string; value: unknown }
/** The main process, as the renderer sees it: what it answers and announces, each when the test says so. */
let answers: { ok: () => void; refuse: () => void }[], announce: (said: Said) => void
let settings: typeof import('../src/renderer/src/core/settings')
beforeEach(async () => {
  vi.resetModules()
  answers = []
  vi.stubGlobal('window', { acai: {
    invoke: (channel: string) => channel === 'app.settings' ? Promise.resolve({ ok: true, value: { 'profile.role': '' } })
      : new Promise((done) => answers.push({ ok: () => done({ ok: true }), refuse: () => done({ ok: false, error: { code: 'invalid', message: '' } }) })),
    on: (_channel: string, fn: (said: Said) => void) => { announce = fn; return () => {} },
  } })
  settings = await import('../src/renderer/src/core/settings')
  await settings.loadSettings()
})
const key = 'profile.role'
const shown = () => settings.getSetting(key)

it('keeps what is being typed when older changes are announced, before or after their answers', async () => {
  void settings.setSetting(key, 'D'); void settings.setSetting(key, 'Di'); void settings.setSetting(key, 'Dir')
  announce({ key, value: 'D' })
  expect(shown()).toBe('Dir')
  for (const a of answers) a.ok()
  await Promise.resolve()
  announce({ key, value: 'Di' })
  expect(shown()).toBe('Dir')
  announce({ key, value: 'Dir' })
  expect(shown()).toBe('Dir')
})

it('takes the last one as it was stored, and then what others change', () => {
  void settings.setSetting(key, ' Dir'); announce({ key, value: 'Dir' })
  expect(shown()).toBe('Dir')
  announce({ key, value: 'Médica' })
  expect(shown()).toBe('Médica')
})

it('waits for no announcement of a change that was refused', async () => {
  const refused = settings.setSetting(key, 'x'.repeat(999))
  answers[0]!.refuse()
  await expect(refused).rejects.toMatchObject({ code: 'invalid' })
  announce({ key, value: 'Médica' })
  expect(shown()).toBe('Médica')
})
