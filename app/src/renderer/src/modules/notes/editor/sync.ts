import type { Editor } from '@tiptap/core'
import type { Node, Schema } from '@tiptap/pm/model'
import { notesContract, restoresBefore, type DocField, type NoteDetail } from '@shared/contracts/notes'
import type { Doc } from '@shared/types'
import { client } from '../../../core/api'
import { Autosave, autosaveFor } from '../autosave'
import { keepCopy, unlessGone } from '../recovery'
import { fromElsewhere } from './elsewhere'
import { bring, merge, stepsTo } from './merge'
import { readable } from './readable'

const notes = client(notesContract)
/** Tells this window's own changes from those made elsewhere. */
export const origin = crypto.randomUUID()
type Text = { toJSON(): unknown }
const known = new WeakMap<Autosave<Text>, Sync>()

/**
 * Keeps one document of a note equal here and in the database. It remembers the last stored text it saw; a save made from an older
 * one is refused, and then both changes are joined and saved again. Nothing typed on either side is left out: where both
 * changed the same words, both versions stay.
 */
export class Sync {
  readonly save: Autosave<Text>
  /** the newest text of this window; undefined until something is typed or arrives */
  text: Text | undefined
  private editor: Editor | null = null
  onLocked: (locked: boolean) => void = () => {}
  private base: Doc
  private seen: number
  private restoring: Promise<void> | null = null

  private constructor(private schema: Schema, private note: NoteDetail, private field: DocField) {
    this.base = readable(schema, note[field]).doc
    this.seen = note.revs?.[field] ?? 0
    this.save = autosaveFor<Text>(`${note.id}:${field}`, (text) => this.store(text))
  }
  /** Text still waiting to be saved from an earlier visit to the note is taken up again. */
  static open(schema: Schema, note: NoteDetail, field: DocField): Sync {
    const fresh = new Sync(schema, note, field)
    const sync = known.get(fresh.save) ?? fresh
    known.set(sync.save, sync)
    return sync
  }

  /** The editor that shows this document, while there is one. */
  attach(editor: Editor | null): void {
    this.editor = editor
    // the editor may add an empty last line, which is not something the person changed
    if (editor && !this.save.dirty) this.base = editor.state.doc.toJSON() as Doc
  }
  change(text: Text): void { this.text = text; this.save.change(text) }

  private async store(text: Text): Promise<void> {
    const doc = text.toJSON() as Doc
    try {
      const seen = await notes[this.field === 'userDoc' ? 'setUserDoc' : 'setAiDoc']({ id: this.note.id, doc, origin, seen: this.seen })
      if (seen > this.seen) { this.seen = seen; this.base = doc }
      return
    } catch (e) {
      if ((e as { code?: string }).code === 'doc_restored') return this.afterRestore()
      if ((e as { code?: string }).code !== 'stale_doc') throw e
    }
    await this.pull()
    // the newest text now has their change in it, and is saved next
    this.change(this.editor?.state.doc ?? this.save.pending?.value ?? text)
  }

  /** Brings in what changed elsewhere: into the editor, or into the text still waiting to be saved when the note was left. */
  async pull(): Promise<void> {
    const note = await notes.get({ id: this.note.id })
    const seen = note.revs?.[this.field] ?? 0
    if (seen <= this.seen) return
    // what waits to be saved is from the library that was replaced: it is not joined with the restored text
    if (restoresBefore(seen) > restoresBefore(this.seen) && this.save.dirty) return this.afterRestore()
    const { doc, locked } = readable(this.schema, note[this.field])
    const before = this.base
    this.base = doc
    this.seen = seen
    const editor = this.editor
    const theirs = this.node(doc)
    if (!editor || editor.isDestroyed) {
      const waiting = this.save.pending?.value
      if (waiting) this.change(merge(this.node(before), this.node(waiting.toJSON() as Doc), theirs)); else this.text = theirs
      return
    }
    const ours = this.node(editor.state.doc.toJSON() as Doc)
    const steps = this.save.dirty ? bring(this.node(before), ours, theirs) : stepsTo(ours, theirs)
    if (steps.length) {
      editor.view.dispatch(fromElsewhere(editor.state.tr, steps))
      this.text = editor.state.doc
    }
    if (this.save.dirty) this.change(editor.state.doc)
    else { this.base = editor.state.doc.toJSON() as Doc; this.onLocked(locked) }
  }
  /**
   * A backup was restored while this window had text that was not saved. That text goes into a copy of the note, never over the
   * restored one, which is then what this window shows.
   */
  private afterRestore(): Promise<void> {
    this.restoring ??= (async () => {
      const editor = (): Editor | null => (this.editor && !this.editor.isDestroyed ? this.editor : null)
      const same = (a: Doc, b: Doc): boolean => this.node(a).eq(this.node(b))
      let kept: Doc | null = null
      for (;;) {
        const note = await notes.get({ id: this.note.id }).catch(unlessGone)
        const mine = (editor()?.state.doc.toJSON() ?? this.save.pending?.value.toJSON() ?? this.text?.toJSON() ?? this.base) as Doc
        // asked again after each wait: the person may have typed on
        if (!same(mine, this.base) && !(kept && same(mine, kept))) {
          await keepCopy(this.note, this.seen, this.field, mine)
          kept = mine
          continue
        }
        this.save.discard()
        if (!note) return
        const { doc, locked } = readable(this.schema, note[this.field])
        this.base = doc
        this.seen = note.revs?.[this.field] ?? 0
        const shown = editor()
        if (!shown) { this.text = this.node(doc); return }
        const steps = stepsTo(this.node(shown.state.doc.toJSON() as Doc), this.node(doc))
        if (steps.length) shown.view.dispatch(fromElsewhere(shown.state.tr, steps))
        this.text = shown.state.doc
        this.base = shown.state.doc.toJSON() as Doc
        this.onLocked(locked)
        return
      }
    })().finally(() => { this.restoring = null })
    return this.restoring
  }
  private node(doc: Doc): Node { return this.schema.nodeFromJSON(doc) }
}
