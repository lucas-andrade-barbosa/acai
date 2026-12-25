/** What the home page, folders and trash do, apart from drawing: their calls to main and what they tell the person. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOST_QUERY, type SearchHit } from '@shared/contracts/library'
import type { Folder } from '@shared/types'

const app = vi.hoisted(() => {
  const calls: { channel: string; input: any }[] = []
  const listeners = new Map<string, Set<(p: unknown) => void>>()
  const state = { calls, listeners, answer: (_channel: string, _input: any): unknown => undefined, toasts: [] as { text: string; action?: { run(): void } }[], errors: [] as unknown[] }
  ;(globalThis as any).window = {
    location: { hash: '' }, addEventListener: () => {},
    acai: {
      invoke: async (channel: string, input: unknown) => {
        calls.push({ channel, input })
        try { return { ok: true, value: state.answer(channel, input) } } catch (e) { return { ok: false, error: { code: 'internal', message: (e as Error).message } } }
      },
      on: (channel: string, fn: (p: unknown) => void) => { const set = listeners.get(channel) ?? new Set(); listeners.set(channel, set.add(fn)); return () => set.delete(fn) },
    },
  }
  return state
})
vi.mock('../src/renderer/src/ui', () => ({
  confirm: async () => true,
  toast: (text: string, o: { action?: { run(): void } } = {}) => { app.toasts.push({ text, ...(o.action ? { action: o.action } : {}) }) },
  toastError: (e: unknown) => { app.errors.push(e) },
}))

const state = await import('../src/renderer/src/modules/library/state')
const { followNotes } = await import('../src/renderer/src/modules/library/paged')
const { rowAfter } = await import('../src/renderer/src/modules/library/lists')
const { noteAt, preview, searchFor } = await import('../src/renderer/src/modules/library/addresses')
const { go, queryOf, useRouter } = await import('../src/renderer/src/core/router')
const { addStrings } = await import('../src/renderer/src/core/i18n')
const { strings } = await import('../src/renderer/src/modules/library/strings')
addStrings(strings)

const ids = Array.from({ length: 1201 }, (_, i) => `n${i}`)
const folder = (id: string, parentId: string | null = null): Folder => ({ id, parentId, name: id, icon: null, description: '', instructions: '', pinned: false, position: 0, createdAt: 0 })
const sizes = (channel: string) => app.calls.filter((c) => c.channel === channel).map((c) => c.input.ids.length)
const settle = () => new Promise((r) => setTimeout(r, 20))
beforeEach(() => { app.calls.length = 0; app.toasts.length = 0; app.errors.length = 0; app.answer = () => undefined })

describe('more notes than one request may name', () => {
  it.each([
    ['notes.trash', () => state.trashNotes(ids)], ['notes.restore', () => state.restoreNotes(ids)], ['notes.destroy', () => state.destroyNotes(ids)],
    ['notes.setFavorite', () => state.setFavorite(ids, true)], ['notes.tagNotes', () => state.tagNotes(ids, 't', true)],
  ])('%s goes in batches', async (channel, run) => {
    await run()
    expect(sizes(channel)).toEqual([500, 500, 201])
    expect(app.errors).toEqual([])
  })
  it('reads their summaries in batches', async () => {
    app.answer = (_c, input) => input.ids.map((id: string) => ({ id }))
    expect((await state.summariesOf(ids)).map((n) => n.id)).toEqual(ids)
  })
  it('undoes all of them with one "Undo"', async () => {
    await state.trashNotes(ids)
    expect(app.toasts).toHaveLength(1)
    app.toasts[0]!.action!.run()
    await settle()
    expect(app.calls.filter((c) => c.channel === 'notes.restore').flatMap((c) => c.input.ids)).toEqual(ids)
  })
  it('says how many went through when a batch fails, and undoes those', async () => {
    let batch = 0
    app.answer = (channel) => { if (channel === 'notes.trash' && ++batch === 2) throw new Error('disk full') }
    expect(await state.trashNotes(ids)).toHaveLength(500)
    expect(sizes('notes.trash')).toEqual([500, 500])
    expect(app.errors).toHaveLength(1)
    expect(app.toasts.map((x) => x.text)).toEqual([expect.stringContaining('500')])
    expect(app.toasts[0]!.text).toContain('1201')
    app.toasts[0]!.action!.run()
    await settle()
    expect(app.calls.filter((c) => c.channel === 'notes.restore').flatMap((c) => c.input.ids)).toEqual(ids.slice(0, 500))
  })
})

describe('taking notes out of a folder', () => {
  it('counts and undoes only those that were in it', async () => {
    app.answer = (channel) => (channel === 'notes.removeFromFolder' ? { removed: ['a'] } : { added: [] })
    await state.removeFromFolder(['a', 'b'], folder('Mãe'))
    app.toasts[0]!.action!.run()
    await settle()
    expect(app.calls.find((c) => c.channel === 'notes.addToFolder')!.input.ids).toEqual(['a'])
  })
  it('says nothing when none was in it', async () => {
    app.answer = () => ({ removed: [] })
    await state.removeFromFolder(['b'], folder('Mãe'))
    expect(app.toasts).toEqual([])
  })
})

describe('deleting a folder', () => {
  const folders = [folder('mae'), folder('filha', 'mae'), folder('outra')]
  it.each([['/folder/outra', '/folder/outra'], ['/folder/mae', '/'], ['/folder/filha', '/']])('from %s ends at %s', async (from, to) => {
    state.useLibrary.setState({ folders })
    go(from)
    await state.deleteFolder(folders[0]!)
    expect(useRouter.getState().path).toBe(to)
  })
})

it('reads a list again when folders change, not only when notes do', async () => {
  for (const event of ['notes:changed', 'notes:foldersChanged']) {
    const reload = vi.fn()
    const stop = followNotes(reload)
    for (const fn of app.listeners.get(event) ?? []) fn({ ids: [] })
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
    stop()
    expect(app.listeners.get(event)!.size).toBe(0)
  }
})

it('gives the focus to the row that takes the place of those deleted', () => {
  const rows = ['a', 'b', 'c', 'd']
  expect(rowAfter(rows, new Set(['b']), 'b')).toBe('c')
  expect(rowAfter(rows, new Set(['b', 'c']), 'b')).toBe('d')
  expect(rowAfter(rows, new Set(['d']), 'd')).toBe('c')
  expect(rowAfter(rows, new Set(['a', 'b']), 'c')).toBe('c')
  expect(rowAfter(rows, new Set(['b']), undefined)).toBe('c')
  expect(rowAfter(rows, new Set(rows), 'a')).toBeUndefined()
})

describe('searching', () => {
  const line = { segmentId: 's1', startMs: 9000, speaker: null, snippet: 'o prazo' }
  const hit = (title: string, snippet: string, passages = [line]) => ({ note: { id: 'n1', title }, snippet, passages }) as unknown as SearchHit
  it('opens a note found by what was said at the line shown', () => {
    const { snippet, path } = preview(hit('Semanal', ''), 'prazo')
    expect(snippet).toBe('o prazo')
    expect(path).toBe(noteAt('n1', line))
    expect(Object.fromEntries(queryOf(path))).toEqual({ panel: 'transcript', line: 's1', t: '9000' })
    expect(preview(hit('Semanal', 'texto da nota'), 'prazo')).toEqual({ snippet: 'texto da nota', path: '/note/n1' })
    expect(preview(hit('Prazo final', ''), 'prazo')).toEqual({ path: '/note/n1' })
  })
  it('never asks for more than a search takes', () => {
    expect(queryOf(searchFor('palavra '.repeat(200))).get('q')).toHaveLength(MOST_QUERY)
    expect(queryOf(searchFor('a & b')).get('q')).toBe('a & b')
  })
  it('stays on the search page with its text when asked for again', () => {
    go('/'); state.openSearch()
    expect(useRouter.getState().path).toBe('/search')
    go('/search?q=prazo&tag=t1')
    const before = state.useLibrary.getState().asked
    state.openSearch()
    expect(useRouter.getState().path).toBe('/search?q=prazo&tag=t1')
    expect(state.useLibrary.getState().asked).toBe(before + 1)
  })
  it('does not organise a note that is in the trash', () => {
    expect(state.noteToOrganise('/note/n1?view=mine')).toBe('n1')
    state.useLibrary.setState({ trashed: 'n1' })
    expect(state.noteToOrganise('/note/n1')).toBeUndefined()
    expect(state.noteToOrganise('/note/n2')).toBe('n2')
    expect(state.noteToOrganise('/')).toBeUndefined()
    state.useLibrary.setState({ trashed: null })
  })
})

describe('asking about the notes selected', () => {
  it('opens a conversation about them, and says why when there are too many', () => {
    go('/')
    state.askAbout(ids.slice(0, 101))
    expect(useRouter.getState().path).toBe('/')
    expect(app.toasts.map((x) => x.text)).toEqual(['Uma conversa alcança no máximo 100 notas, e 101 estão selecionadas. Selecione menos, ou pergunte sobre uma pasta.'])
    state.askAbout(ids.slice(0, 100))
    expect(queryOf(useRouter.getState().path).get('notes')!.split(',')).toEqual(ids.slice(0, 100))
    expect(app.toasts).toHaveLength(1)
  })
})
