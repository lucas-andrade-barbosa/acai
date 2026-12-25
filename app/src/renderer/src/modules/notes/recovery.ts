/**
 * Words typed before a backup was restored that had not been saved. They are not written over the restored note: the text goes into a
 * note of its own, and the person is told.
 */
import { notesContract, restoresBefore, type DocField } from '@shared/contracts/notes'
import type { Doc } from '@shared/types'
import { client } from '../../core/api'
import { pendingOf, textWaits } from './autosave'

const notes = client(notesContract)
/** How the copy is named and what is said, set by the screen that has the words in the person's language. */
export const recovery = {
  name: (title: string): string => title,
  /** the text is in the note `id`, called `name` */
  told: (_name: string, _id: string): void => {},
  /** only a title was not saved; `id` is its note, or null when the backup does not have it */
  toldTitle: (_title: string, _id: string | null): void => {},
}
/** the title each note has in this window, which is what the person knows it by */
const titles = new Map<string, string>()
export function knowTitle(id: string, title: string): void { titles.set(id, title) }

interface Copy { made: { id: string; name: string } | null; /** the title typed and not saved, which goes with the text */ title: string | null; last: Promise<unknown> }
/** one copy for each note and restore, however many of its texts were waiting */
const copies = new Map<string, Copy>()
function copyOf(id: string, seen: number): Copy {
  const key = `${id}:${restoresBefore(seen)}`
  const copy = copies.get(key) ?? { made: null, title: null, last: Promise.resolve() }
  copies.set(key, copy)
  return copy
}

export function unlessGone(e: unknown): null {
  if ((e as { code?: string }).code !== 'note_not_found') throw e
  return null
}

/** Stores the text in the copy, one call at a time, and tells the person once it is there. */
export function keepCopy(note: { id: string; title: string }, seen: number, field: DocField, doc: Doc): Promise<void> {
  const copy = copyOf(note.id, seen)
  const job = copy.last.catch(() => {}).then(async () => {
    const before = copy.made
    const typed = copy.title ?? pendingOf<{ title: string }>(`${note.id}:title`)?.title
    const name = before?.name ?? recovery.name(typed || (titles.get(note.id) ?? note.title))
    const { id } = await notes.recover({ ...(before ? { copy: before.id } : {}), title: name, [field]: doc })
    copy.made = { id, name }
    // another restore may have taken the copy away, and then this is a new one
    if (id !== before?.id) recovery.told(name, id)
  })
  copy.last = job
  return job
}

export async function saveTitle(id: string, { title, seen }: { title: string; seen: number }): Promise<void> {
  try { await notes.setTitle({ id, title, seen }) } catch (e) {
    if ((e as { code?: string }).code !== 'doc_restored') throw e
    const now = await notes.get({ id }).catch(unlessGone)
    if (!title || title === now?.title) return
    const copy = copyOf(id, seen)
    // the text that waits takes the title with it; one whose text was saved is only told, as a note with nothing in it helps nobody
    if (copy.made ? copy.made.name === recovery.name(title) : textWaits(id)) copy.title = title
    else recovery.toldTitle(title, now && id)
  }
}
