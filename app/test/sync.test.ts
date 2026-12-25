import { getSchema, type Editor } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import { beforeEach, expect, it, vi } from 'vitest'
import type { NoteDetail } from '@shared/contracts/notes'
import type { Doc, DocNode } from '@shared/types'

// the database, as the window sees it
let stored: Doc, rev = 0, wait: Promise<void> | null = null, notes = 0
vi.stubGlobal('window', { addEventListener: () => {}, acai: { on: () => () => {}, invoke: async (channel: string, input: { doc: Doc; seen: number }) => {
  if (channel === 'notes.get') { const value = structuredClone({ userDoc: stored, revs: { userDoc: rev, aiDoc: 0 } }); await wait; return { ok: true, value } }
  if (channel !== 'notes.setUserDoc') return { ok: true }
  if (input.seen !== rev) return { ok: false, error: { code: 'stale_doc', message: '' } }
  stored = structuredClone(input.doc)
  return { ok: true, value: ++rev }
} } })
const { Sync } = await import('../src/renderer/src/modules/notes/editor/sync')
const { noteExtensions } = await import('../src/renderer/src/modules/notes/editor/extensions')
const schema = getSchema(noteExtensions({ placeholder: '', taskLabel: '', slash: { show: () => {}, key: () => false, image: () => {} } }))
const p = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const image: DocNode = { type: 'image', attrs: { src: 'acai-file://attachment/1' } }
const doc = (...content: DocNode[]): Doc => ({ type: 'doc', content })
const now = () => stored.content!.map((n) => n.content?.map((c) => c.text).join('') ?? n.type)
const elsewhere = (...content: DocNode[]) => { stored = doc(...content); rev++ }

function open(...content: DocNode[]) {
  stored = doc(...content)
  const sync = Sync.open(schema, { id: `n${notes++}`, userDoc: stored, revs: { userDoc: rev, aiDoc: 0 } } as unknown as NoteDetail, 'userDoc')
  const editor = { schema, isDestroyed: false, state: EditorState.create({ doc: schema.nodeFromJSON(stored) }), view: { dispatch: (tr: EditorState['tr']) => { editor.state = editor.state.apply(tr) } } }
  sync.attach(editor as unknown as Editor)
  return { sync, type(at: number, text: string) { editor.state = editor.state.apply(editor.state.tr.insertText(text, at)); sync.change(editor.state.doc) }, get shown() { return editor.state.doc.textContent } }
}
beforeEach(() => { rev = 3; wait = null })

it('joins changes made above and below what is not saved yet', async () => {
  const n = open(p('a'), p('b'), p('c'))
  n.type(5, ' meu')
  elsewhere(image, p('a deles'), p('b'), p('c deles'))
  await n.sync.pull()
  await n.sync.save.flush()
  expect(now()).toEqual(['image', 'a deles', 'b meu', 'c deles'])
  expect(n.shown).toBe('a delesb meuc deles')
})
it.each([['before', false], ['while', true]])('keeps both changes when the note is left %s they arrive', async (_when, during) => {
  const n = open(p('um'), p('dois'))
  n.type(3, ' meu')
  elsewhere(p('um'), p('dois deles'))
  let go = () => {}
  if (during) wait = new Promise((r) => { go = r })
  const pulling = during ? n.sync.pull() : null
  n.sync.attach(null)
  go()
  await pulling
  await n.sync.save.flush()
  expect(now()).toEqual(['um meu', 'dois deles'])
  expect(n.sync.save.dirty).toBe(false)
})
it('keeps both when the note is left while a save made from an older text is on its way', async () => {
  const n = open(p('um'), p('dois'))
  n.type(3, ' meu')
  elsewhere(p('um'), p('dois deles'))
  let go = () => {}
  wait = new Promise((r) => { go = r })
  const saving = n.sync.save.flush()
  await new Promise((r) => setTimeout(r, 5))
  const pulling = n.sync.pull()
  n.sync.attach(null)
  go()
  await Promise.all([saving, pulling])
  await n.sync.save.flush()
  expect(now()).toEqual(['um meu', 'dois deles'])
})
