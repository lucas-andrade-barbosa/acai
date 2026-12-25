/** Reading what the person chose and turning it into notes. Notes are only written through the notes service. */
import { toldMarks } from '@shared/told'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { AppError } from '@shared/contract'
import { recordingContract } from '@shared/contracts/recording'
import type { CsvMapping, CsvPreview, DateOrder, FailReason, ImportPreview, ImportResult, SkipReason } from '@shared/contracts/transfer'
import { markdownToDoc } from '@shared/doc'
import type { Doc, Id } from '@shared/types'
import { fromJson, toJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { removeTree } from '../../lib/remove'
import { guessMapping, hasContentColumns, parseCsv, type Table } from './csv'
import type { RemoteNote } from './granola'
import { EXPORT_FORMAT, exportedLibrary, exportedNote, MANIFEST, type ExportedLibrary, type ExportedNote } from './format'
import { diskFile, folderFiles, isZipError, textFile, TooLarge, zipFiles, type SourceFile } from './sources'
import { parseCues, parseTranscriptText, type Line } from './subtitles'
import { dateFromName, dateOrderOf, decodeText, fold, frontList, frontValue, keepLines, parseDate, splitFrontMatter, tidyMarkdown, withoutIdSuffix } from './text'

const MAX_TEXT = 8_000_000
const MAX_CSV = 60_000_000
const MAX_MANIFEST = 300_000_000
const MAX_RECORD = 200_000_000
const MAX_ATTACHMENT = 2_000_000_000

/** `transcript` is a text the person said is one, whatever its file is called; from the dialogs a `.txt` is notes */
type Kind = 'markdown' | 'text' | 'subtitles' | 'transcript'
const KINDS: Record<string, Exclude<Kind, 'transcript'> | 'csv'> = { '.md': 'markdown', '.markdown': 'markdown', '.mdown': 'markdown', '.txt': 'text', '.vtt': 'subtitles', '.srt': 'subtitles', '.csv': 'csv' }

export interface Staged {
  files: { kind: Kind; file: SourceFile }[]
  csv: { preview: CsvPreview; table: Table; mtime: number; place: string }[]
  libraries: { data: ExportedLibrary; find(path: string): SourceFile | undefined }[]
  ignored: number
  failed: { name: string; reason: FailReason }[]
}

/** Looks at the chosen paths without writing anything. */
export function scan(paths: string[]): Staged {
  const staged: Staged = { files: [], csv: [], libraries: [], ignored: 0, failed: [] }
  const loose: SourceFile[] = []
  for (const path of paths) {
    try {
      const stat = lstatSync(path)
      if (stat.isDirectory()) {
        const found = folderFiles(path)
        staged.ignored += found.ignored
        collect(staged, found.files, 1)
      } else if (extname(path).toLowerCase() === '.zip') {
        const found = zipFiles(path, stat.mtimeMs)
        staged.ignored += found.ignored
        collect(staged, found.files, 1)
      } else if (stat.isFile()) loose.push(diskFile(path))
    } catch (e) {
      staged.failed.push({ name: basename(path), reason: isZipError(e) ? 'bad_zip' : 'unreadable' })
    }
  }
  collect(staged, loose, 0)
  // a list of pages exported beside the pages themselves would import every meeting twice
  const hasMarkdown = staged.files.some((f) => f.kind === 'markdown')
  for (const c of staged.csv) c.preview.include = !hasMarkdown || hasContentColumns(c.preview.mapping)
  return staged
}

/** `depth` counts the zips already opened: a zip inside a chosen zip or folder is opened, one inside that is not. */
function collect(staged: Staged, files: SourceFile[], depth: number): void {
  let rest = files
  // our own export is read from its JSON; the Markdown beside it is the same notes again
  for (const manifest of files.filter((f) => `${f.name}${f.ext}` === MANIFEST).sort((a, b) => a.dir.length - b.dir.length)) {
    if (!rest.includes(manifest)) continue
    try {
      const json = JSON.parse(manifest.read(MAX_MANIFEST).toString('utf8')) as { format?: unknown }
      if (json.format !== EXPORT_FORMAT) continue
      const data = exportedLibrary.parse(json)
      const base = manifest.dir.join('/')
      const at = (path: string): string => (base ? `${base}/${path}` : path)
      // an `acai.json` picked alone has no files around it
      if (!depth) {
        staged.failed.push({ name: manifest.label, reason: 'export_alone' })
        rest = rest.filter((f) => f !== manifest)
        continue
      }
      const byLabel = new Map(rest.map((f) => [f.label, f]))
      staged.libraries.push({ data, find: (path) => byLabel.get(at(path)) })
      // only what the export itself wrote is read through it; anything else in the folder is imported like any file
      const own = new Set([manifest.label, ...data.notes.flatMap((n) => [n.record, n.markdown, ...n.files].map(at))])
      rest = rest.filter((f) => !own.has(f.label))
    } catch (e) {
      staged.failed.push({ name: manifest.label, reason: e instanceof TooLarge ? 'too_big' : 'bad_export' })
      rest = rest.filter((f) => f !== manifest)
    }
  }
  for (const file of rest) {
    if (file.ext !== '.zip' || depth > 1) { add(staged, file); continue }
    try {
      const inner = zipFiles(file.read(MAX_ATTACHMENT), file.mtime, file.origin)
      staged.ignored += inner.ignored
      collect(staged, inner.files, depth + 1)
    } catch (e) { staged.failed.push({ name: file.label, reason: e instanceof TooLarge ? 'too_big' : 'bad_zip' }) }
  }
}

function add(staged: Staged, file: SourceFile): void {
  const kind = KINDS[file.ext]
  if (!kind) { staged.ignored++; return }
  if (kind !== 'csv') { staged.files.push({ kind, file }); return }
  try {
    const table = parseCsv(decodeText(file.read(MAX_CSV)))
    if (!table.headers.length || !table.rows.length) throw new Error('empty')
    const mapping = guessMapping(table.headers)
    const order = mapping.date === null ? null : dateOrderOf(table.rows.map((r) => r[mapping.date!] ?? ''))
    staged.csv.push({
      table, mtime: file.mtime, place: placeOf(file),
      preview: {
        key: `csv${staged.csv.length}`, name: file.label, headers: table.headers, rows: table.rows.length,
        sample: table.rows.slice(0, 3).map((r) => table.headers.map((_h, i) => (r[i] ?? '').slice(0, 200))), mapping, dateOrder: order, include: true,
      },
    })
  } catch (e) { staged.failed.push({ name: file.label, reason: e instanceof TooLarge ? 'too_big' : 'bad_csv' }) }
}

export function preview(token: string, staged: Staged): ImportPreview {
  const count = (kind: Kind): number => staged.files.filter((f) => f.kind === kind).length
  return {
    token,
    counts: {
      markdown: count('markdown'), text: count('text'), subtitles: count('subtitles'), ignored: staged.ignored,
      acai: staged.libraries.reduce((n, l) => n + l.data.notes.length, 0),
    },
    csv: staged.csv.map((c) => c.preview), failed: staged.failed,
  }
}

export type CsvChoice = { include: boolean; mapping: CsvMapping; dateOrder: DateOrder }

interface Draft {
  title: string; titleSource?: 'user' | 'event' | 'ai' | 'none'; createdAt: number; hash: string
  /** the folders as written in the source, to tell apart equal texts kept in different places */
  path: string
  userDoc?: Doc | null; aiDoc?: Doc | null
  people: { name: string; email: string | null; isMe?: boolean }[]
  /** made only when the note is, so that skipped files leave no empty folders */
  folders: string[][]; tags: Id[]; lines: Line[]
  /** the id it had in the Açaí that exported it */
  originalId?: string
  /** hash of where the file is */
  file?: string
  /** came without its transcript, which a later run may bring */
  awaiting?: boolean
}

export class Importer {
  readonly result: ImportResult
  /** the last note made */
  last: Id | null = null
  /** content hash -> the folder paths of notes with that content: from earlier imports, and from this one */
  private earlier = new Map<string, Set<string>>()
  /** content and file of what earlier imports read, which finds a file again whatever folder is chosen */
  private files: Set<string>
  private seen = new Map<string, Set<string>>()
  private originals: Set<string>
  private times: Set<number>

  constructor(private ctx: Ctx, failed: ImportResult['failed']) {
    this.result = { imported: 0, skipped: [], failed: [...failed] }
    const stored = (path: string): string[] => ctx.db.all<{ v: unknown }>(
      `SELECT json_extract(meta, '${path}') AS v FROM notes WHERE json_valid(meta)`).flatMap((r) => (typeof r.v === 'string' ? [r.v] : []))
    this.files = new Set(ctx.db.all<{ v: unknown }>(
      `SELECT json_extract(meta, '$.transfer.hash') || ' ' || json_extract(meta, '$.transfer.file') AS v FROM notes WHERE json_valid(meta)`)
      .flatMap((r) => (typeof r.v === 'string' ? [r.v] : [])))
    for (const r of ctx.db.all<{ hash: unknown; folder: unknown }>(
      `SELECT json_extract(meta, '$.transfer.hash') AS hash, json_extract(meta, '$.transfer.folder') AS folder FROM notes WHERE json_valid(meta)`)) {
      if (typeof r.hash === 'string') this.remember(this.earlier, r.hash, typeof r.folder === 'string' ? r.folder : '')
    }
    this.originals = new Set(stored('$.transfer.originalId'))
    this.times = new Set(ctx.db.all<{ t: number }>('SELECT created_at AS t FROM notes').map((r) => r.t))
  }

  private get notes() { return this.ctx.use('notes') }
  private remember(where: Map<string, Set<string>>, hash: string, folder: string): void { where.set(hash, (where.get(hash) ?? new Set()).add(folder)) }
  skip(name: string, reason: SkipReason): void { this.result.skipped.push({ name, reason }) }
  fail(name: string, reason: FailReason): void { this.result.failed.push({ name, reason }) }

  /** createdAt is what lists page by, so two imported notes never share one */
  private unique(at: number): number {
    let t = Math.round(at)
    while (this.times.has(t)) t++
    this.times.add(t)
    return t
  }

  /** The folder at this path, created where it is missing. */
  folder(path: string[]): Id | null {
    let parent: Id | null = null
    for (const part of path) {
      const name = part.trim().slice(0, 120)
      if (!name) continue
      parent = this.childFolder(parent, name)
    }
    return parent
  }
  private childFolder(parentId: Id | null, name: string, extra: { icon?: string | null; description?: string; instructions?: string; pinned?: boolean } = {}): Id {
    const found = this.notes.folders().find((f) => f.parentId === parentId && f.name.toLowerCase() === name.toLowerCase())
    return found?.id ?? this.notes.saveFolder({ name, parentId, ...extra }).id
  }
  /** the existing tag with this name, or a new one */
  tag(name: string, color: string | null = null): Id | null {
    const clean = name.replace(/^#+/, '').trim().slice(0, 60)
    return clean ? this.notes.saveTag({ name: clean, color }).id : null
  }

  private create(draft: Draft): void {
    // the same text elsewhere is another note. It is the one already here when it is the very file read before, sits in
    // the same folder, or was picked with no folder at all
    const known = this.seen.get(draft.hash)
    if (known && (!draft.path || known.has(draft.path))) throw new Duplicate(draft.hash)
    const before = this.earlier.get(draft.hash)
    if (before && (!draft.path || before.has(draft.path))) throw new Duplicate(draft.hash)
    if (draft.file && this.files.has(`${draft.hash} ${draft.file}`)) throw new Duplicate(draft.hash)
    this.ctx.db.tx(() => {
      const [first, ...others] = draft.folders.map((path) => this.folder(path)).filter((f): f is Id => !!f)
      const transfer = { hash: draft.hash, folder: draft.path, ...(draft.file ? { file: draft.file } : {}), ...(draft.originalId ? { originalId: draft.originalId } : {}), ...(draft.awaiting ? { awaiting: true } : {}) }
      const { id } = this.notes.create({
        title: draft.title.slice(0, 500), titleSource: draft.titleSource ?? (draft.title ? 'user' : 'none'), source: 'import',
        createdAt: this.unique(draft.createdAt), meta: { transfer }, ...(first ? { folderId: first } : {}),
      })
      this.notes.update(id, { ...(draft.userDoc ? { userDoc: draft.userDoc } : {}), ...(draft.aiDoc ? { aiDoc: draft.aiDoc } : {}) })
      if (draft.people.length) this.notes.setPeople(id, draft.people.slice(0, 200))
      for (const folder of others) this.notes.addToFolder([id], folder)
      if (draft.tags.length) this.notes.setTags(id, draft.tags)
      for (const line of draft.lines) this.segment(id, { id: randomUUID(), source: 'import', redacted: false, ...line })
      this.last = id
    })
    this.remember(this.seen, draft.hash, draft.path)
    this.result.imported++
  }

  private segment(noteId: Id, s: Line & { id: string; source: string; redacted: boolean; hidden?: boolean }): void {
    this.ctx.db.run(`INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text, final, redacted, hidden)
      VALUES (:id, :noteId, :source, :speaker, :startMs, :endMs, :text, 1, :redacted, :hidden)`,
    { id: s.id, noteId, source: s.source, speaker: s.speaker, startMs: Math.round(s.startMs), endMs: Math.round(s.endMs), text: s.text, redacted: s.redacted, hidden: !!s.hidden })
  }

  // ---- one Markdown, text or subtitle file

  file(kind: Kind, file: SourceFile): void {
    const text = decodeText(file.read(MAX_TEXT))
    if (!text.trim()) return this.skip(file.label, 'empty')
    const base = withoutIdSuffix(file.name)
    const named = dateFromName(base)
    const dirs = file.dir.map(withoutIdSuffix).filter((d) => d.trim())

    if (kind === 'subtitles' || kind === 'transcript') {
      const lines = kind === 'subtitles' ? parseCues(text) : parseTranscriptText(text)
      if (!lines.length) return this.fail(file.label, 'no_transcript')
      // "Weekly.transcript.vtt" is called Weekly; a leftover too short to mean anything gives way to the whole name
      const rest = (named?.rest ?? base).replace(/[ ._-]+(transcript|transcrição)$/i, '')
      const title = rest.length >= 4 ? rest : base
      return this.create({
        title, createdAt: named?.at ?? (file.mtime || Date.now()), hash: hashOf(['cues', title, named?.at ?? null, lines]),
        people: [], folders: [dirs], tags: [], lines, path: dirs.join('/').toLowerCase(), file: placeOf(file),
      })
    }

    const { data, body: whole } = splitFrontMatter(text)
    const original = frontValue(data, 'acai id')
    if (original && (this.notes.exists(original) || this.originals.has(original))) return this.skip(file.label, 'exists')
    let body = whole
    const heading = kind === 'markdown' ? firstHeading(body) : null
    const title = frontValue(data, 'title', 'titulo') || heading?.text || (named ? named.rest || base : base)
    if (heading?.leading && heading.text === title) body = body.slice(heading.end)
    const written = parseDate(frontValue(data, 'date', 'data', 'created', 'created at', 'createdat', 'created time', 'criado em', 'data de criacao', 'data da reuniao'))
      ?? propertyDate(body) ?? named?.at ?? null
    const folderNames = dirs.length ? [] : frontList(data, 'folders', 'folder', 'pasta', 'pastas')
    const tags = frontList(data, 'tags', 'tag', 'etiquetas').map((t) => this.tag(t)).filter((t): t is Id => !!t)
    this.create({
      title, createdAt: written ?? (file.mtime || Date.now()), hash: hashOf(['doc', title, written, body.trim()]),
      userDoc: body.trim() ? markdownToDoc(kind === 'markdown' ? tidyMarkdown(body, { tables: !!original }) : keepLines(body)) : null,
      people: frontList(data, 'attendees', 'participants', 'participantes', 'presentes', 'people').map(parsePerson).filter((p) => !!p),
      folders: dirs.length ? [dirs] : folderNames.map((f) => f.split('/')),
      tags, lines: [], file: placeOf(file), path: (dirs.length ? dirs.join('/') : folderNames.join(';')).toLowerCase(), ...(original ? { originalId: original } : {}),
    })
  }

  // ---- one row of a spreadsheet

  row(label: string, row: string[], choice: CsvChoice, mtime: number, place: string): void {
    const get = (field: keyof CsvMapping): string => { const i = choice.mapping[field]; return i === null ? '' : (row[i] ?? '').trim() }
    const [title, date, attendees, notes, summary, transcript] = [get('title'), get('date'), get('attendees'), get('notes'), get('summary'), get('transcript')]
    if (!title && !notes && !summary && !transcript) return this.skip(label, 'empty')
    const written = parseDate(date, choice.dateOrder)
    const split = (s: string, by: RegExp): string[] => s.split(by).map((p) => p.trim()).filter(Boolean)
    this.create({
      title, createdAt: written ?? (mtime || Date.now()), hash: hashOf(['row', title, date, attendees, notes, summary, transcript]),
      userDoc: notes ? markdownToDoc(keepLines(tidyMarkdown(notes))) : null,
      aiDoc: summary ? markdownToDoc(keepLines(tidyMarkdown(summary))) : null,
      people: split(attendees, /[;\n|]/.test(attendees) ? /[;\n|]/ : /,/).map(parsePerson).filter((p) => !!p),
      folders: split(get('folder'), /;/).map((f) => f.split('/')),
      tags: split(get('tags'), /[;,|]/).map((t) => this.tag(t)).filter((t): t is Id => !!t),
      lines: transcript ? parseTranscriptText(transcript) : [], path: get('folder').toLowerCase(), file: place,
    })
  }

  // ---- a note read from Granola with the person's key

  /**
   * `folders`: where it is there, each from the top folder down. `me`: what the person's own lines are called. `own`:
   * whether the note is known to be theirs, and so what the documentation calls "me" is them.
   */
  remote(note: RemoteNote, folders: string[][], me: string, own: boolean): void {
    const original = `${GRANOLA}${note.id}`
    const label = note.title || note.id
    if (this.originals.has(original)) return this.skip(label, 'exists')
    const invited = note.calendar_event?.invitees ?? []
    const people = new Map<string, { name: string; email: string | null }>()
    for (const p of [...(note.attendees ?? []), ...invited]) {
      const key = (p.email || p.name || '').toLowerCase()
      if (key && !people.has(key)) people.set(key, { name: p.name ?? '', email: p.email || null })
    }
    const doc = (markdown: string | null | undefined): Doc | null => (markdown?.trim() ? markdownToDoc(keepLines(tidyMarkdown(markdown))) : null)
    const written = Date.parse(note.calendar_event?.scheduled_start_time ?? note.created_at)
    this.create({
      title: note.title ?? '', createdAt: Number.isFinite(written) ? written : Date.now(), hash: hashOf(['granola', note.id]),
      userDoc: doc(note.private_notes_markdown || note.private_notes_text), aiDoc: doc(note.summary_markdown || note.summary_text),
      people: [...people.values()], folders, tags: [], path: '', originalId: original,
      lines: spoken(note, me, own),
      // no list at all, though it was asked for: an administrator closed transcripts to the API. A later run may bring it
      ...(note.transcript ? {} : { awaiting: true }),
    })
    this.originals.add(original)
    if (!note.transcript) this.result.noTranscript = [...(this.result.noTranscript ?? []), label]
  }

  /** The transcript of a note that came without it; false while the service still holds it back. */
  complete(noteId: Id, remote: RemoteNote, me: string, own: boolean): void {
    const label = remote.title || remote.id
    // thrown away while its transcript was coming: nothing is added to it
    if (!this.ctx.db.get('SELECT 1 FROM notes WHERE id = :noteId AND trashed_at IS NULL', { noteId })) return this.skip(label, 'gone')
    if (!remote.transcript) { this.result.noTranscript = [...(this.result.noTranscript ?? []), label]; return }
    const note = this.notes.get(noteId)
    const { awaiting: _, ...transfer } = note.meta['transfer'] as Record<string, unknown>
    let added = false
    this.ctx.db.tx(() => {
      // lines that got here since, from a recording made on this note, are not mixed with the old ones
      if (!this.ctx.db.get('SELECT 1 FROM segments WHERE note_id = :noteId', { noteId })) {
        for (const line of spoken(remote, me, own)) this.segment(noteId, { id: randomUUID(), source: 'import', redacted: false, ...line })
        added = true
      }
      this.notes.update(noteId, { meta: { ...note.meta, transfer } })
    })
    // a transcript panel that is open reads the lines again
    if (added) this.ctx.broadcast(recordingContract, 'linesRestored', { noteId })
    this.result.completed = (this.result.completed ?? 0) + 1
  }

  // ---- our own export

  /** exported folder id -> folder here */
  folderMap(library: ExportedLibrary): (id: string) => Id | null {
    const byId = new Map(library.folders.map((f) => [f.id, f]))
    const made = new Map<string, Id>()
    const resolve = (id: string, seen: Set<string>): Id | null => {
      const f = byId.get(id)
      if (!f || seen.has(id)) return made.get(id) ?? null
      seen.add(id)
      const known = made.get(id)
      if (known) return known
      const parent = f.parentId ? resolve(f.parentId, seen) : null
      const local = this.childFolder(parent, f.name.slice(0, 120), { icon: f.icon, description: f.description, instructions: f.instructions, pinned: f.pinned })
      made.set(id, local)
      return local
    }
    return (id) => resolve(id, new Set())
  }

  exported(record: string, library: ExportedLibrary, folderOf: (id: string) => Id | null, find: (path: string) => SourceFile | undefined): void {
    const source = find(record)
    if (!source) return this.fail(record, 'unreadable')
    const bytes = source.read(MAX_RECORD)
    let raw: unknown
    try { raw = JSON.parse(bytes.toString('utf8')) } catch { return this.fail(record, 'bad_export') }
    const parsed = exportedNote.safeParse(raw)
    if (!parsed.success) return this.fail(String((raw as { title?: unknown } | null)?.title ?? '?'), 'bad_export')
    const n: ExportedNote = parsed.data
    const label = n.title || n.id
    const transfer = (n.meta['transfer'] ?? {}) as { originalId?: unknown; hash?: unknown }
    const original = typeof transfer.originalId === 'string' ? transfer.originalId : n.id
    if ([n.id, original].some((id) => this.notes.exists(id) || this.originals.has(id))) return this.skip(label, 'exists')

    const { db, paths } = this.ctx
    const folders = n.folderIds.map(folderOf).filter((f): f is Id => !!f)
    const tags = n.tagIds.map((id) => library.tags.find((t) => t.id === id)).filter((t) => !!t).map((t) => this.tag(t.name, t.color)).filter((t): t is Id => !!t)
    const free = (table: 'segments' | 'attachments' | 'tasks' | 'note_versions', id: string): string => (db.get(`SELECT 1 FROM ${table} WHERE id = :id`, { id }) ? randomUUID() : id)
    const made = new Set<string>()
    try {
      db.tx(() => {
        const [first, ...others] = folders
        const template = n.templateId && db.get('SELECT 1 FROM templates WHERE id = :id', { id: n.templateId }) ? n.templateId : null
        const { id } = this.notes.create({
          title: n.title, titleSource: n.titleSource, source: 'import', createdAt: this.unique(n.createdAt), ...(n.eventId ? { eventId: n.eventId } : {}),
          // a mark in a file may be somebody else's: it is shown and exported as such
          meta: { ...n.meta, ...(n.meta['told'] === undefined ? {} : { told: toldMarks(n.meta).map((m) => ({ ...m, imported: true })) }), transfer: { ...transfer, originalId: original, source: n.source, /** one that is not here */ template: template ? undefined : n.templateId ?? undefined } }, ...(first ? { folderId: first } : {}),
        })
        // files first, so that images inside the text can point at their new ids
        const renamed = new Map<string, string>()
        for (const a of n.attachments) {
          const source = find(a.file)
          if (!source) { this.fail(a.name, 'unreadable'); continue }
          const data = source.read(MAX_ATTACHMENT)
          const attachmentId = free('attachments', a.id)
          if (attachmentId !== a.id) renamed.set(a.id, attachmentId)
          // sound goes where the app keeps its own
          const folder = join(a.kind === 'audio' ? paths.audio : paths.attachments, id)
          made.add(folder)
          mkdirSync(folder, { recursive: true })
          const path = join(folder, attachmentId + (/^\.\w{1,8}$/.exec(source.ext)?.[0] ?? ''))
          writeFileSync(path, data)
          db.run('INSERT INTO attachments (id, note_id, kind, name, mime, path, bytes, created_at, meta) VALUES (:id, :noteId, :kind, :name, :mime, :path, :bytes, :createdAt, :meta)',
            { id: attachmentId, noteId: id, kind: a.kind, name: a.name, mime: a.mime, path, bytes: data.length, createdAt: a.createdAt || Date.now(), meta: toJson(a.meta) })
        }
        const relink = (text: string): string => { for (const [from, to] of renamed) text = text.replaceAll(from, to); return text }
        const userDoc = n.userDoc && fromJson<Doc>(relink(JSON.stringify(n.userDoc)), n.userDoc)
        const aiDoc = n.aiDoc && fromJson<Doc>(relink(JSON.stringify(n.aiDoc)), n.aiDoc)
        if (n.people.length) this.notes.setPeople(id, n.people)
        for (const f of others) this.notes.addToFolder([id], f)
        if (tags.length) this.notes.setTags(id, tags)
        const segments = new Map<string, string>()
        for (const s of n.segments) {
          const segmentId = free('segments', s.id)
          segments.set(s.id, segmentId)
          this.segment(id, { ...s, id: segmentId })
        }
        for (const t of n.tasks) {
          const owner = t.owner ? this.notes.person({ name: t.owner.name, email: t.owner.email }).id : null
          db.run(`INSERT INTO tasks (id, note_id, title, owner_id, due_at, status, segment_id, external, kept, created_at, updated_at)
            VALUES (:id, :noteId, :title, :owner, :dueAt, :status, :segment, :external, :kept, :createdAt, :updatedAt)`, {
            id: free('tasks', t.id), noteId: id, title: t.title, owner, dueAt: t.dueAt, status: t.status, segment: t.segmentId ? segments.get(t.segmentId) ?? null : null,
            external: toJson(t.external), kept: t.kept, createdAt: t.createdAt, updatedAt: t.updatedAt,
          })
        }
        // the text comes after its tasks, so that its checkboxes find them
        this.notes.update(id, {
          ...(userDoc ? { userDoc } : {}), ...(aiDoc ? { aiDoc } : {}), ...(n.startedAt !== null ? { startedAt: n.startedAt } : {}),
          ...(n.endedAt !== null ? { endedAt: n.endedAt } : {}), ...(n.summaryLanguage ? { summaryLanguage: n.summaryLanguage } : {}),
          ...(template ? { templateId: template } : {}), ...(n.status === 'ready' || n.status === 'failed' ? { status: n.status } : {}),
        })
        for (const v of n.versions) {
          db.run('INSERT INTO note_versions (id, note_id, template_id, doc, text, model, created_at) VALUES (:id, :noteId, :templateId, :doc, :text, :model, :createdAt)',
            { id: free('note_versions', v.id), noteId: id, templateId: v.templateId, doc: relink(v.doc), text: v.text, model: v.model, createdAt: v.createdAt })
        }
      })
    } catch (e) {
      // the rows were rolled back; the files go too
      for (const folder of made) removeTree(folder)
      throw e
    }
    this.originals.add(original)
    this.result.imported++
  }
}

class Duplicate extends Error {
  constructor(readonly hash: string) { super('already imported'); this.name = 'Duplicate' }
}

/** Makes a note of one transcript whose text is at hand, or finds the note made of the same one before. */
export function importTranscript(ctx: Ctx, { name, text, at }: { name: string; text: string; at?: number | undefined }): { noteId: Id; made: boolean } {
  const importer = new Importer(ctx, [])
  try { importer.file('transcript', textFile(name, text, at ?? Date.now())) } catch (e) {
    if (!(e instanceof Duplicate)) throw e
    // the one still in use before one in the trash
    const before = ctx.db.get<{ id: Id }>("SELECT id FROM notes WHERE json_valid(meta) AND json_extract(meta, '$.transfer.hash') = :hash ORDER BY trashed_at IS NOT NULL, created_at DESC LIMIT 1", { hash: e.hash })
    if (before) return { noteId: before.id, made: false }
    throw e
  }
  if (!importer.last) throw new AppError('import_no_transcript', 'There is no transcript in this text.')
  return { noteId: importer.last, made: true }
}

/**
 * The transcript, with times from its first line. Speakers: a name the service gives is kept. "me" is documented as
 * the note's owner, so it is this person only in a note known to be theirs. The audio source says nothing: phone and
 * watch recordings mark every line as the microphone.
 */
function spoken(note: RemoteNote, me: string, own: boolean): Line[] {
  const at = (value: string | null | undefined): number | null => { const t = Date.parse(value ?? ''); return Number.isFinite(t) ? t : null }
  const lines = note.transcript ?? []
  const start = at(lines[0]?.start_time) ?? 0
  return lines.filter((l) => l.text.trim()).map((l) => {
    const from = Math.max(0, (at(l.start_time) ?? start) - start)
    const mine = l.speaker?.attribution === 'me'
    const speaker = mine && own ? me : l.speaker?.name || (mine ? note.owner?.name : null) || l.speaker?.diarization_label || null
    return { startMs: from, endMs: Math.max(from, (at(l.end_time) ?? start) - start), speaker, text: l.text }
  })
}

/** marks, in a note's `meta.transfer.originalId`, that it came from Granola and which one it is */
export const GRANOLA = 'granola:'

export async function runImport(ctx: Ctx, staged: Staged, choices: Record<string, CsvChoice>, progress: (done: number, total: number) => void): Promise<ImportResult> {
  const importer = new Importer(ctx, staged.failed)
  const jobs: { name: string; run(): void }[] = []
  for (const { kind, file } of staged.files) jobs.push({ name: file.label, run: () => importer.file(kind, file) })
  for (const { preview: p, table, mtime, place } of staged.csv) {
    const choice: CsvChoice = choices[p.key] ?? { include: p.include, mapping: p.mapping, dateOrder: p.dateOrder ?? 'dmy' }
    if (!choice.include) continue
    table.rows.forEach((row, i) => jobs.push({ name: `${p.name}: ${i + 2}`, run: () => importer.row(`${p.name}: ${i + 2}`, row, choice, mtime, place) }))
  }
  for (const library of staged.libraries) {
    let folderOf: ((id: string) => Id | null) | null = null
    library.data.notes.forEach((n, i) => jobs.push({ name: `${MANIFEST}: ${i + 1}`, run: () => importer.exported(n.record, library.data, folderOf ??= importer.folderMap(library.data), library.find) }))
  }

  for (const [i, job] of jobs.entries()) {
    try { job.run() } catch (e) {
      if (e instanceof Duplicate) importer.skip(job.name, 'duplicate')
      else {
        importer.fail(job.name, e instanceof TooLarge ? 'too_big' : isZipError(e) ? 'bad_zip' : 'internal')
        // only the kind of error: messages can carry paths or note text
        ctx.log.warn('could not import an item', { error: e instanceof Error ? e.name : typeof e })
      }
    }
    if (i % 10 === 9 || i === jobs.length - 1) {
      progress(i + 1, jobs.length)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  ctx.log.info('import finished', { imported: importer.result.imported, skipped: importer.result.skipped.length, failed: importer.result.failed.length })
  return importer.result
}

const hashOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const placeOf = (file: SourceFile): string => hashOf(file.origin.toLowerCase())

/** The first `# title` outside code; `leading` when nothing comes before it. */
function firstHeading(body: string): { text: string; leading: boolean; end: number } | null {
  let fenced = false, at = 0, before = false
  for (const line of body.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    const m = fenced ? null : /^#[ \t]+(.+?)[ \t#]*$/.exec(line)
    if (m) return { text: m[1]!.replace(/\*\*|__|`/g, '').trim(), leading: !before, end: at + line.length + 1 }
    if (line.trim()) before = true
    at += line.length + 1
  }
  return null
}

/** Some exports put "Created: …" lines under the title instead of front matter. */
function propertyDate(body: string): number | null {
  for (const line of body.trimStart().split('\n', 8)) {
    const m = /^([\p{L} ]{3,30}):\s+(.+)$/u.exec(line.trim())
    if (!m) { if (line.trim()) break; continue }
    if (['date', 'data', 'created', 'created at', 'created time', 'criado em', 'data de criacao'].includes(fold(m[1]!))) return parseDate(m[2]!)
  }
  return null
}

/** "Ana Souza <ana@acme.com>", an address alone, or a name. */
export function parsePerson(value: string): { name: string; email: string | null } | null {
  const v = value.trim().replace(/^\[\[|\]\]$/g, '')
  if (!v || v.length > 300) return null
  const angle = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(v)
  if (angle) return { name: angle[1]!.replace(/^"|"$/g, ''), email: angle[2]! }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? { name: '', email: v } : { name: v, email: null }
}
