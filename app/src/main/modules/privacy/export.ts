import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { AppError } from '@shared/contract'
import { clock } from '@shared/text'
import type { Doc } from '@shared/types'
import { fromJson, type Db } from '../../core/db'
import { freeName, plainName } from '../attachments/open'
import { unusedFiles } from '../attachments/unused'
import { compose, localIso, markdownFile } from '../documents/compose'
import { spokenLines } from '../documents/service'
import { walk } from './files'
import { quoted, tables } from './tables'

type Lang = 'pt-BR' | 'en'
export interface ExportDeps { db: Db; userData: string; audioDir: string; attachmentsDir: string; now(): number }

const WORDS = { 'pt-BR': { notes: 'notas', untitled: 'Sem título' }, en: { notes: 'notes', untitled: 'Untitled' } }
/** Never leave the computer: the key store's table and the app lock's. Columns that look like credentials are dropped from any table. */
const PRIVATE_TABLES = new Set(['secrets', 'privacy_lock'])
const PRIVATE_COLUMN = /(^|_)(token|secret|password|api_?key)$/i

const pad = (n: number): string => String(n).padStart(2, '0')
const day = (at: number): string => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }

/** A name Windows accepts: no reserved characters or device names, no trailing dot or space, not too long. */
export function safeName(text: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = [...text.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 80).join('').replace(/[. ]+$/, '')
  if (!clean) return fallback
  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(\..*)?$/i.test(clean) ? `_${clean}` : clean
}

const inside = (parent: string, path: string): boolean => {
  const rel = relative(resolve(parent), resolve(path))
  return !rel || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** `Acai-2026-03-09`, then `-2`, `-3`...: an existing export is never written into. */
function newFolder(parent: string, name: string): string {
  for (let n = 1; ; n++) {
    const path = join(parent, n === 1 ? name : `${name}-${n}`)
    try { mkdirSync(path); return path } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
}

interface NoteRow { id: string; title: string; created_at: number; started_at: number | null; trashed_at: number | null; user_doc: string | null; ai_doc: string | null; meta: string | null }

/** The same text as a note exported on its own, with everything in it. */
function markdown(db: Db, note: NoteRow, lang: Lang): string {
  const people = db.all<{ name: string; email: string | null }>(`SELECT p.name, p.email FROM note_people np JOIN people p ON p.id = np.person_id
    WHERE np.note_id = :id ORDER BY p.name COLLATE NOCASE`, { id: note.id })
  const written = { title: note.title, startedAt: note.started_at, createdAt: note.created_at, userDoc: fromJson<Doc | null>(note.user_doc, null), aiDoc: fromJson<Doc | null>(note.ai_doc, null), meta: fromJson(note.meta, {}), people }
  return markdownFile({
    title: note.title, date: localIso(note.created_at), acai_id: note.id, trashed: note.trashed_at ? localIso(note.trashed_at) : undefined,
    attendees: people.map((p) => (p.email && p.email !== p.name ? `${p.name} <${p.email}>` : p.name)),
    // the front matter has the attendees, with their addresses
  }, compose(written, spokenLines(db, note.id), { userNotes: true, aiNotes: true, people: false, transcript: true }, lang, clock, true))
}

function writeNotes(db: Db, folder: string, lang: Lang): number {
  const dir = join(folder, WORDS[lang].notes)
  mkdirSync(dir)
  const used = new Set<string>()
  const notes = db.all<NoteRow>('SELECT id, title, created_at, started_at, trashed_at, user_doc, ai_doc, meta FROM notes ORDER BY created_at')
  for (const note of notes) {
    const base = `${day(note.started_at ?? note.created_at)} ${safeName(note.title, WORDS[lang].untitled)}`
    let name = base
    // Windows compares names without case
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`
    used.add(name.toLowerCase())
    writeFileSync(join(dir, `${name}.md`), markdown(db, note, lang), { flag: 'wx' })
  }
  return notes.length
}

/** Row by row, so a large library is never held in memory at once. */
function writeData(db: Db, path: string, files: Map<string, string>): void {
  const file = openSync(path, 'wx')
  try {
    writeSync(file, '{')
    tables(db).plain.filter((t) => !PRIVATE_TABLES.has(t)).forEach((table, i) => {
      writeSync(file, `${i ? ',' : ''}\n${JSON.stringify(table)}: [`)
      let first = true
      for (const row of db.raw.prepare(`SELECT * FROM ${quoted(table)}`).iterate()) {
        // what the person wrote about themselves goes into a backup, not into an export that may be handed on
        if (table === 'settings' && String(row.key).startsWith('profile.')) continue
        const kept = Object.entries(row).filter(([column]) => !PRIVATE_COLUMN.test(column))
        const named = table === 'attachments' && files.get(resolve(String(row['path'])))
        if (named) kept.push(['file', `attachments/${named}`])
        const json = JSON.stringify(Object.fromEntries(kept.map(([k, v]) => [k, v instanceof Uint8Array ? { base64: Buffer.from(v).toString('base64') } : v])))
        writeSync(file, `${first ? '' : ','}\n${json}`)
        first = false
      }
      writeSync(file, ']')
    })
    writeSync(file, '\n}\n')
  } finally { closeSync(file) }
}

/** Files attached to a note leave with the name the person knows, not the id they are kept by. By their path here. */
function realNames(db: Db, root: string): Map<string, string> {
  const used = new Map<string, Set<string>>(), out = new Map<string, string>()
  for (const { name, path } of db.all<{ name: string; path: string }>("SELECT name, path FROM attachments WHERE kind = 'file' ORDER BY created_at, id")) {
    if (!inside(root, path)) continue
    const folder = relative(root, dirname(path)).replace(/\\/g, '/'), taken = used.get(folder) ?? new Set()
    used.set(folder, taken)
    out.set(resolve(path), `${folder}/${freeName(plainName(name), taken)}`)
  }
  return out
}

/** `names`: what files are called there, by their path here; `without`: ids of those that stay. */
async function copyTree(from: string, to: string, { names, without }: { names?: Map<string, string>; without?: Set<string> } = {}): Promise<void> {
  for (const f of await walk(from)) {
    // copies made only to be opened by another program
    if (f.rel.startsWith('.') || without?.has(basename(f.rel).split('.')[0]!)) continue
    const target = join(to, names?.get(resolve(f.path)) ?? f.rel)
    await mkdir(dirname(target), { recursive: true })
    // a file removed while we copy is simply not part of the export
    await copyFile(f.path, target).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e })
  }
}

export async function exportAll(deps: ExportDeps, parent: string, lang: Lang): Promise<{ path: string; notes: number }> {
  if (inside(deps.userData, parent)) throw new AppError('export_inside_data', 'Choose a folder outside the app data folder.')
  const folder = newFolder(parent, `Acai-${day(deps.now())}`)
  // the database is read without pausing, so notes and data.json agree with each other
  const notes = writeNotes(deps.db, folder, lang)
  const names = realNames(deps.db, deps.attachmentsDir)
  writeData(deps.db, join(folder, 'data.json'), names)
  await copyTree(deps.audioDir, join(folder, 'audio'))
  await copyTree(deps.attachmentsDir, join(folder, 'attachments'), { names, without: await unusedFiles(deps.db) })
  return { path: folder, notes }
}
