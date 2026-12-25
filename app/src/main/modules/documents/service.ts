import { AppError } from '@shared/contract'
import type { NoteDetail } from '@shared/contracts/notes'
import { docText } from '@shared/doc'
import { toldMarks } from '@shared/told'
import type { Doc, DocNode, Id, Segment } from '@shared/types'
import { newId, type Db } from '../../core/db'
import type { Services } from '../../core/module'
import type { FileCopies } from '../../services'
import { explain } from '../attachments/open'
import { titleOf } from './compose'
import { words, type Lang } from './words'

/** Copies and joins notes. */
export class Copies {
  constructor(private db: Db, private notes: () => Services['notes'], private files: () => Pick<Services['attachments'], 'copies'>, private lang: () => Lang, private tasks: () => Services['tasks'] | null = () => null) {}

  /** A new note with the same text, tasks, conversation, files, people, folders and tags. */
  duplicate(id: Id): Promise<NoteDetail> {
    return this.withFiles([id], (place) => {
      const from = this.notes().get(id)
      const to = this.notes().create({ title: `${titleOf(from, this.lang())} (${words[this.lang()].copy})`, titleSource: 'user', source: from.source })
      const lines = this.copyLines(from.id, to.id, 0)
      this.copyLinks(from.id, to.id)
      this.tasks()?.copy(to.id, [{ id: from.id, lines }])
      const told = toldMarks(from.meta)
      place(to.id)
      this.notes().update(to.id, {
        ...(told.length ? { meta: { ...to.meta, told, ...(this.untold(from) ? { untold: true } : {}) } } : {}),
        userDoc: from.userDoc && relink(from.userDoc, from.id, to.id, lines), aiDoc: from.aiDoc && relink(from.aiDoc, from.id, to.id, lines),
        startedAt: from.startedAt, endedAt: from.endedAt, templateId: from.templateId, summaryLanguage: from.summaryLanguage,
      })
      return this.notes().get(to.id)
    })
  }

  /** One note from several, in the order they happened, with copies of their files. The originals go to the trash with their own, so they can still come back. */
  async merge(ids: Id[]): Promise<NoteDetail> {
    const from = [...new Set(ids)]
    this.together(from)
    return this.withFiles(from, (place) => {
      const all = this.together(from).sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt) || a.createdAt - b.createdAt)
      const first = all[0]!
      const pick = <K extends keyof NoteDetail>(key: K): NoteDetail[K] => all.find((n) => n[key] !== null)?.[key] ?? (null as NoteDetail[K])
      const to = this.notes().create({ title: first.title, titleSource: first.titleSource, createdAt: first.createdAt, source: first.source })
      let end = 0
      const docs = all.map((n) => {
        const lines = this.copyLines(n.id, to.id, end)
        // the next conversation starts where this one ended
        end = this.db.get<{ end: number | null }>('SELECT max(end_ms) AS end FROM segments WHERE note_id = :id', { id: to.id })?.end ?? 0
        this.copyLinks(n.id, to.id)
        return { note: n, lines, userDoc: n.userDoc && relink(n.userDoc, n.id, to.id, lines), aiDoc: n.aiDoc && relink(n.aiDoc, n.id, to.id, lines) }
      })
      const join = (field: 'userDoc' | 'aiDoc'): Doc | null => {
        const with_ = docs.filter((d) => hasContent(d[field]))
        if (with_.length < 2) return with_[0]?.[field] ?? null
        return { type: 'doc', content: with_.flatMap((d): DocNode[] => [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: titleOf(d.note, this.lang()) }] }, ...(d[field]!.content ?? [])]) }
      }
      this.tasks()?.copy(to.id, docs.map((d) => ({ id: d.note.id, lines: d.lines })))
      const times = all.flatMap((n) => n.startedAt ?? []), ends = all.flatMap((n) => n.endedAt ?? [])
      // each mark stays with the conversation it was made about
      // one that was not recorded is told apart by when its note was made, never by a time another mark already has
      // (a merged note starts when its first conversation did); one conversation keeps one mark, the newest
      const taken = new Set(all.flatMap((n) => toldMarks(n.meta).flatMap((m) => m.recording ?? [])))
      const marks = all.flatMap((n) => toldMarks(n.meta).map((m) => {
        if (m.recording !== null) return m
        let recording = n.startedAt ?? n.createdAt
        if (taken.has(recording)) recording = n.createdAt
        while (taken.has(recording)) recording++
        taken.add(recording)
        return { ...m, recording }
      }))
      const told = [...new Map(marks.sort((a, b) => a.at - b.at).map((m) => [m.recording, m])).values()]
      this.notes().update(to.id, {
        ...(told.length ? { meta: { ...to.meta, told, ...(all.some((n) => this.untold(n)) ? { untold: true } : {}) } } : {}),
        userDoc: join('userDoc'), aiDoc: join('aiDoc'), startedAt: times.length ? Math.min(...times) : null, endedAt: ends.length ? Math.max(...ends) : null,
        eventId: pick('eventId'), templateId: pick('templateId'), summaryLanguage: pick('summaryLanguage'),
      })
      place(to.id)
      const merged = this.notes().get(to.id)
      this.notes().trash(from)
      return merged
    })
  }

  /** Whether some conversation in a note has nothing noted about it: the copy has no recordings to tell that from. */
  private untold(n: NoteDetail): boolean {
    const marks = toldMarks(n.meta)
    if (!marks.length || n.meta.untold === true) return true
    if (!this.db.get("SELECT 1 FROM sqlite_master WHERE name = 'recording_sessions'")) return false
    return this.db.all<{ at: number }>('SELECT started_at AS at FROM recording_sessions WHERE note_id = :id', { id: n.id }).some((s) => !marks.some((m) => m.recording === s.at))
  }

  /** The files are copied first, as they may be large. The rest happens whole or not at all, and then no copy stays behind. */
  private async withFiles(from: Id[], make: (place: (to: Id) => void) => NoteDetail): Promise<NoteDetail> {
    // a note that is gone says so before anything is copied
    for (const id of from) this.notes().get(id)
    let copies: FileCopies | null = null
    try {
      const made = copies = await this.files().copies(from)
      return this.db.tx(() => make(made.place))
    } catch (e) {
      copies?.drop()
      // its files went with it, so this comes before what the disk said about them
      if (from.some((id) => !this.notes().exists(id))) throw new AppError('note_deleted_copying', 'A note was deleted while it was being copied. Nothing changed.')
      throw explain(e)
    }
  }
  /** The notes to be merged. One in the trash was put there meanwhile, by the person or by another merge, which has its text already. */
  private together(ids: Id[]): NoteDetail[] {
    const all = ids.map((id) => this.notes().get(id))
    if (all.some((n) => n.trashedAt !== null)) throw new AppError('note_trashed_merging', 'One of these notes is in the trash. Nothing changed.')
    return all
  }

  /** Copies the conversation; the result says which new line stands for each old one. */
  private copyLines(from: Id, to: Id, offset: number): Map<Id, Id> {
    const ids = this.db.all<{ id: string }>('SELECT id FROM segments WHERE note_id = :from ORDER BY start_ms, rowid', { from }).map((r) => [r.id, newId()] as const)
    this.db.run(`INSERT INTO segments (id, note_id, source, speaker_id, speaker, start_ms, end_ms, text, final, redacted, voice, named, hidden)
      SELECT m.value ->> 1, :to, s.source, s.speaker_id, s.speaker, s.start_ms + :offset, s.end_ms + :offset, s.text, s.final, s.redacted, s.voice, s.named, s.hidden
      FROM json_each(:ids) m JOIN segments s ON s.id = m.value ->> 0 ORDER BY m.key`, { to, offset, ids: JSON.stringify(ids) })
    // a voice is known by its recording, so those of two notes never mix
    this.db.run('INSERT OR IGNORE INTO voice_names (note_id, source, voice, name) SELECT :to, source, voice, name FROM voice_names WHERE note_id = :from', { from, to })
    return new Map(ids)
  }
  private copyLinks(from: Id, to: Id): void {
    this.db.run('INSERT OR IGNORE INTO note_people (note_id, person_id, role) SELECT :to, person_id, role FROM note_people WHERE note_id = :from', { from, to })
    this.db.run('INSERT OR IGNORE INTO note_folders (note_id, folder_id, added_at) SELECT :to, folder_id, added_at FROM note_folders WHERE note_id = :from', { from, to })
    this.db.run('INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT :to, tag_id FROM note_tags WHERE note_id = :from', { from, to })
  }
}

/** What was said, as it may leave the app: finished lines, without those taken out or hidden. */
export const spokenLines = (db: Db, id: Id): Pick<Segment, 'startMs' | 'endMs' | 'speaker' | 'source' | 'text'>[] =>
  db.all('SELECT start_ms AS startMs, end_ms AS endMs, speaker, source, text FROM segments WHERE note_id = :id AND final = 1 AND redacted = 0 AND hidden = 0 ORDER BY start_ms, rowid', { id })

export const hasContent = (doc: Doc | null): boolean => !!doc && (docText(doc).trim() !== '' || JSON.stringify(doc).includes('"image"'))

/** Links that opened a place in the old note open the same place in the new one. */
function relink(doc: Doc, from: Id, to: Id, lines: Map<Id, Id>): Doc {
  const node = <T extends DocNode | Doc>(n: T): T => ({
    ...n,
    ...('marks' in n && n.marks ? { marks: n.marks.map((m) => {
      const href = m.type === 'link' ? String(m.attrs?.href ?? '') : ''
      if (!href.startsWith(`acai:/note/${from}`)) return m
      return { ...m, attrs: { ...m.attrs, href: href.replace(from, to).replace(/([?&]line=)([^&]+)/, (all, key: string, line: string) => (lines.has(line) ? key + lines.get(line)! : all)) } }
    }) } : {}),
    ...(n.content ? { content: n.content.map(node) } : {}),
  })
  return node(doc)
}
