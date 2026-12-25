/** Writing the library out as a zip of Markdown, JSON and attachments. One note is written by the documents module. */
import { createReadStream, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative } from 'node:path'
import { AppError } from '@shared/contract'
import type { ExportResult, TransferLang } from '@shared/contracts/transfer'
import type { NoteDetail } from '@shared/contracts/notes'
import { clock } from '@shared/text'
import type { Folder, Id, Tag } from '@shared/types'
import { fromJson } from '../../core/db'
import { fileName } from '../../files'
import { compose, localIso, markdownFile } from '../documents/compose'
import { spokenLines } from '../documents/service'
import type { Ctx } from '../../core/module'
import { unusedFiles } from '../attachments/unused'
import { EXPORT_FORMAT, MANIFEST } from './format'
import { ZipWriter } from './zip'
import { freeName, plainName } from '../attachments/open'
import { sampleSql } from '../notes/sample'

/** what a note without a title is called in file names */
const UNTITLED = { 'pt-BR': 'Sem título', en: 'Untitled' }

interface SegmentRow { id: string; source: string; speaker: string | null; start_ms: number; end_ms: number; text: string; redacted: number; hidden: number }
const segmentsOf = (ctx: Ctx, noteId: Id): SegmentRow[] =>
  ctx.db.all<SegmentRow>('SELECT id, source, speaker, start_ms, end_ms, text, redacted, hidden FROM segments WHERE note_id = :noteId ORDER BY start_ms, rowid', { noteId })

const two = (n: number): string => String(n).padStart(2, '0')
export const day = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` }
const personText = (p: { name: string; email: string | null }): string => (p.email && p.email !== p.name ? `${p.name} <${p.email}>` : p.name)

interface Names { folders: Map<Id, Folder>; tags: Map<Id, Tag> }
const names = (ctx: Ctx): Names => ({
  folders: new Map(ctx.use('notes').folders().map((f) => [f.id, f])),
  tags: new Map(ctx.use('notes').tags().map((t) => [t.id, t])),
})
function folderPath(all: Map<Id, Folder>, id: Id): Folder[] {
  const path: Folder[] = []
  for (let f = all.get(id); f && !path.includes(f); f = f.parentId ? all.get(f.parentId) : undefined) path.unshift(f)
  return path
}

/** The note as the file a person reads in the zip; the JSON beside it is what an import reads. */
function markdown(ctx: Ctx, note: NoteDetail, at: Names, lang: TransferLang): string {
  return markdownFile({
    title: note.title, date: localIso(note.createdAt), acai_id: note.id,
    folders: note.folderIds.map((id) => folderPath(at.folders, id).map((f) => f.name).join('/')),
    tags: note.tagIds.flatMap((id) => at.tags.get(id)?.name ?? []),
    attendees: note.people.map(personText),
    // the front matter has the attendees, with their addresses
  }, compose(note, spokenLines(ctx.db, note.id), { userNotes: true, aiNotes: true, people: false, transcript: true }, lang, clock, true))
}

/** Only files of the app's own folder leave it, and never a database. */
export function insideUserData(userData: string, path: string): string | null {
  try {
    const real = realpathSync(path)
    const rel = relative(realpathSync(userData), real)
    return rel && !rel.startsWith('..') && !isAbsolute(rel) && !/\.sqlite(-\w+)?$/i.test(rel) && statSync(real).isFile() ? real : null
  } catch { return null }
}

/** Pages by (createdAt, id): two notes can share a millisecond, and `createdAt <` alone would skip one. */
export function noteIds(ctx: Ctx, folderId: Id | null): Id[] {
  const folder = folderId === null ? '' : `AND id IN (WITH RECURSIVE t(id) AS (SELECT :folderId UNION SELECT c.id FROM folders c JOIN t ON c.parent_id = t.id)
    SELECT note_id FROM note_folders WHERE folder_id IN (SELECT id FROM t))`
  const out: Id[] = []
  let after = { at: -Number.MAX_SAFE_INTEGER, id: '' }
  for (;;) {
    const page = ctx.db.all<{ id: string; created_at: number }>(
      `SELECT id, created_at FROM notes WHERE trashed_at IS NULL AND NOT ${sampleSql('notes')} AND (created_at, id) > (:at, :id) ${folder} ORDER BY created_at, id LIMIT 500`,
      { ...after, ...(folderId === null ? {} : { folderId }) })
    if (!page.length) return out
    for (const r of page) out.push(r.id)
    after = { at: page.at(-1)!.created_at, id: page.at(-1)!.id }
  }
}

const PACKED = /\.(png|jpe?g|gif|webp|avif|zip|mp3|m4a|mp4|ogg|opus|webm|flac|pdf|docx|xlsx|pptx)$/i

export async function exportNotes(ctx: Ctx, opts: { folderId: Id | null; lang: TransferLang; dest: string; /** also the sound of the recordings */ audio: boolean }, progress: (done: number, total: number) => void): Promise<ExportResult> {
  const ids = noteIds(ctx, opts.folderId)
  const at = names(ctx), unused = await unusedFiles(ctx.db)
  const part = `${opts.dest}.part`
  const zip = new ZipWriter(part)
  let attachments = 0, missing = 0
  const used = new Set<string>()
  const usedFolders = new Set<Id>(), usedTags = new Set<Id>()
  /** what was written for each note, so that reading it back knows which files are the export's own */
  const written: { record: string; markdown: string; files: string[] }[] = []
  try {
    for (const [i, id] of ids.entries()) {
      const note = ctx.use('notes').get(id)
      const segments = segmentsOf(ctx, id)
      for (const f of note.folderIds) for (const folder of folderPath(at.folders, f)) usedFolders.add(folder.id)
      for (const t of note.tagIds) usedTags.add(t)

      const dir = note.folderIds[0] ? folderPath(at.folders, note.folderIds[0]).map((f) => fileName(f.name, 'pasta')) : []
      const base = ['notes', ...dir, `${day(note.createdAt)} ${fileName(note.title, UNTITLED[opts.lang])}`].join('/')
      let path = `${base}.md`
      for (let n = 2; used.has(path.toLowerCase()); n++) path = `${base} (${n}).md`
      used.add(path.toLowerCase())
      zip.add(path, markdown(ctx, note, at, opts.lang), note.createdAt)

      const files: Record<string, unknown>[] = []
      const usedFiles = new Set<string>()
      const rows = ctx.db.all<{ id: string; kind: string; name: string; mime: string; path: string; created_at: number; meta: string }>(
        `SELECT id, kind, name, mime, path, created_at, meta FROM attachments WHERE note_id = :id ${opts.audio ? '' : "AND kind <> 'audio'"} ORDER BY created_at, id`, { id })
      for (const a of rows) {
        // taken out of every text, it waits to be deleted
        if (unused.has(a.id)) continue
        const real = insideUserData(ctx.paths.userData, a.path)
        if (!real) { missing++; continue }
        const ext = /^\.\w{1,8}$/.exec(extname(real))?.[0] ?? ''
        // an image is known in the text by its id; a file has the name the person gave it. A dot at the start would hide it when read back
        const own = a.kind === 'file' ? plainName(a.name).replace(/^\./, '_.') : `${fileName(a.id, 'file')}${ext}`
        const file = `attachments/${fileName(id, 'note')}/${freeName(own, usedFiles)}`
        const size = statSync(real).size
        await zip.addStream(file, createReadStream(real), { compress: !PACKED.test(real) && size < 200_000_000, sizeHint: size })
        attachments++
        files.push({ id: a.id, kind: a.kind, name: a.name, mime: a.mime, file, createdAt: a.created_at, meta: fromJson(a.meta, {}) })
      }

      const tasks = ctx.db.all<Record<string, string | number | null>>(
        `SELECT t.id, t.title, t.due_at, t.status, t.segment_id, t.external, t.kept, t.created_at, t.updated_at, p.name AS owner_name, p.email AS owner_email
         FROM tasks t LEFT JOIN people p ON p.id = t.owner_id WHERE t.note_id = :id ORDER BY t.created_at, t.id`, { id })
      const versions = ctx.db.all<Record<string, string | number | null>>(
        'SELECT id, template_id, doc, text, model, created_at FROM note_versions WHERE note_id = :id ORDER BY created_at, id', { id })
      const record = {
        ...note, trashedAt: undefined, userText: undefined, aiText: undefined,
        people: note.people.map((p) => ({ name: p.name, email: p.email, isMe: p.isMe })),
        segments: segments.map((s) => ({ id: s.id, source: s.source, speaker: s.speaker, startMs: s.start_ms, endMs: s.end_ms, text: s.text, redacted: !!s.redacted, hidden: !!s.hidden })),
        attachments: files,
        tasks: tasks.map((t) => ({
          id: t.id, title: t.title, owner: t.owner_name === null ? null : { name: t.owner_name, email: t.owner_email }, dueAt: t.due_at, status: t.status,
          segmentId: t.segment_id, external: fromJson(t.external as string, {}), kept: t.kept, createdAt: t.created_at, updatedAt: t.updated_at,
        })),
        versions: versions.map((v) => ({ id: v.id, templateId: v.template_id, doc: v.doc, text: v.text, model: v.model, createdAt: v.created_at })),
      }
      // one file per note: a single JSON for a large library would be too big to read back
      const entry = `data/${i + 1}.json`
      zip.add(entry, JSON.stringify(record), note.createdAt)
      written.push({ record: entry, markdown: path, files: files.map((f) => f.file as string) })
      if (i % 10 === 9 || i === ids.length - 1) {
        progress(i + 1, ids.length)
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    const folders = [...usedFolders].map((f) => at.folders.get(f)!)
    const tags = [...usedTags].flatMap((t) => at.tags.get(t) ?? [])
    zip.add(MANIFEST, JSON.stringify({ format: EXPORT_FORMAT, version: 1, exportedAt: Date.now(), notes: written, folders, tags }))
    zip.finish()
    renameSync(part, opts.dest)
  } catch (e) {
    zip.close()
    rmSync(part, { force: true })
    throw e
  }
  ctx.log.info('export finished', { notes: ids.length, attachments, missing })
  return { path: opts.dest, notes: ids.length, attachments, missing }
}
