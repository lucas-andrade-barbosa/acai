import { beforeEach, expect, it, vi } from 'vitest'
import type { Lang } from '@main/language'

const shown = vi.fn(), box = vi.fn(), window = { quiet: false }
vi.mock('electron', () => ({ dialog: { showMessageBox: box } }))
vi.mock('@main/core/window', () => ({ get quiet() { return window.quiet }, mainWindow: () => 'main window', showMainWindow: shown }))
const { askUnanswered } = await import('@main/modules/notes/unanswered')
beforeEach(() => { shown.mockClear(); box.mockReset(); window.quiet = false })

it.each<[Lang, string[]]>([['pt-BR', ['Esperar', 'Sair sem salvar']], ['en', ['Wait', 'Quit without saving']]])('asks in %s, over the window, and only the second button leaves', async (lang, buttons) => {
  const withdrawn = new AbortController().signal
  box.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
  expect([await askUnanswered(lang, withdrawn), await askUnanswered(lang, withdrawn)]).toEqual(['leave', 'wait'])
  // Enter, Esc and taking the question back all mean waiting
  expect(box).toHaveBeenCalledWith('main window', expect.objectContaining({ buttons, defaultId: 0, cancelId: 0, signal: withdrawn }))
  expect(shown).toHaveBeenCalledTimes(2)
})
it('does not ask once the page has answered', async () => {
  expect(await askUnanswered('en', AbortSignal.abort())).toBe('wait')
  expect([box.mock.calls.length, shown.mock.calls.length]).toEqual([0, 0])
})
it('shows nothing in a test run: waits once more, then leaves', async () => {
  window.quiet = true
  const { signal } = new AbortController()
  expect([await askUnanswered('en', signal), await askUnanswered('en', signal)]).toEqual(['wait', 'leave'])
  expect(box).not.toHaveBeenCalled()
})
