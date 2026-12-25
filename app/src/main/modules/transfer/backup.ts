/**
 * Backup and restore. A backup is a zip with a consistent copy of the database, emptied of secrets, and the files kept
 * with notes. Restoring never swaps the open database file: rows are replaced inside one transaction.
 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import type { BackupPreview, BackupResult, RestoreResult } from '@shared/contracts/transfer'
import type { Db, Migration } from '../../core/db'
import type { Ctx } from '../../core/module'
import { removeTree } from '../../lib/remove'
import { OPENED } from '../attachments/open'
import { ZipError, ZipReader, ZipWriter } from './zip'

const INFO = 'backup.json'
const DATABASE = 'acai.sqlite'
const AUTO_NAME = /^acai-backup-auto-\d{4}-\d{2}-\d{2}-\d{6}\.zip$/
/** settings that belong to this computer, not to the data; whether it may open its microphone, and which one, is asked on each, and so is whether calls are asked about while it may not, whether it takes test versions, and its speech model, whoever chose it: another computer may not have it, or be too slow for it */
const LOCAL_SETTINGS = "(key LIKE 'api.%' OR key LIKE 'transfer.%' OR key LIKE 'recording.%' OR key = 'calls.whileOff' OR key LIKE 'ai.chatgpt.%' OR key = 'ai.programs' OR key = 'updates.beta' OR key = 'speech.model' OR key = 'speech.auto' OR key = 'speech.prepared' OR key = 'speech.behind')"
/** What puts words in front of others by itself: off after a restore, until the person turns it on again. Rules are switched off by `automations`. */
const OFF_SETTINGS = "('calendar.notice', 'stoplink.inNotice')"
/** They go with their account when a restore takes it away, so the copy that undoes the restore, and only that one, holds them. */
const UNCONFIRMED = 'calendar_unconfirmed'
/**
 * Tables left out on purpose: emptied in a backup and untouched by a restore. Every other table goes both ways, so one
 * that a feature adds is covered without being named here, unless it holds a key or speaks of this computer only.
 */
const LOCAL_TABLES = new Set([
  // keys, tokens and private calendar addresses
  'secrets',
  // the app lock's password, where there is no key store, and its wrong tries
  'privacy_lock',
  // the mark that this computer's file still holds deleted text
  'privacy_scrub',
  // the reminders already shown here
  'notifications_sent',
  // who is signed in to a server here, which goes with the token, and the links made here with what they still wait for: the server knows the rest
  'share_account', 'share_links', 'share_stopped',
  // the same for shared folders; which version of each note was last seen goes with the notes, in `team_notes`
  'team_folders',
  // the links to ask to stop that still have to be taken down on the server
  'stoplink_open',
  // the assistants let in here, each with a key among the secrets, and what they asked for
  'api_programs',
  'api_requests',
  // for how long no text here shows a file
  'attachment_unused',
  // events a service had not confirmed when this computer sent them: by the time a backup is restored that says nothing
  UNCONFIRMED,
  // the last restore made here
  'transfer_restore',
])
const ROOTS = ['attachments', 'audio'] as const
/** what a restore was about to move, so that one cut short can be undone */
const JOURNAL = 'restore-journal.json'
const SAFETY_NAME = /^before-restore-\d{4}-\d{2}-\d{2}-\d{6}(-\d+)?\.zip$/
const SAFETY_KEEP = 3, SAFETY_DAYS = 30

export const MIGRATIONS: Migration[] = [{
  // the id of the last restore that reached the database, written in the same transaction as its rows
  id: 'transfer/001-restore',
  sql: 'CREATE TABLE transfer_restore (id TEXT PRIMARY KEY);',
}]

const info = z.object({
  format: z.literal('acai-backup'), version: z.literal(1), createdAt: z.number(), audio: z.boolean().catch(false),
  /** where the files were, so their paths can be moved to this computer */
  dirs: z.object({ attachments: z.string(), audio: z.string() }),
})
type Info = z.infer<typeof info>
type Progress = (done: number, total: number) => void

export function stamp(ms: number): string {
  const d = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
}

/** A throwaway folder inside the app's own folder, so moving files out of it stays on one disk. */
export const TMP_PREFIX = 'tmp-transfer-'
function scratch(ctx: Ctx): string { return mkdtempSync(join(ctx.paths.userData, TMP_PREFIX)) }

/** A consistent copy of the database without what stays on this computer, and with no trace of it, nor of deleted text, left in the file. */
function copyForBackup(db: Db, path: string, undoes: boolean): void {
  db.raw.prepare('VACUUM INTO ?').run(path)
  const copy = new DatabaseSync(path)
  try {
    copy.exec('PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON')
    const tables = copy.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as { name: string; sql: string | null }[]
    // search indexes keep the words of deleted text until they are rebuilt
    if (tables.some((t) => t.name === 'privacy_scrub') && copy.prepare('SELECT 1 FROM privacy_scrub').get()) {
      for (const t of tables) if (outsideIndex(t.sql ?? '')) copy.exec(`INSERT INTO ${quote(t.name)}(${quote(t.name)}) VALUES ('rebuild')`)
    }
    for (const t of tables) if (LOCAL_TABLES.has(t.name) && !(undoes && t.name === UNCONFIRMED)) copy.exec(`DELETE FROM ${quote(t.name)}`)
    // what waits to be sent goes from here: a backup, restored later, must not send it again, not even after a crash
    if (tables.some((t) => t.name === 'deliveries')) {
      copy.exec(`UPDATE deliveries SET status = CASE status WHEN 'sending' THEN 'failed' ELSE 'cancelled' END, next_attempt_at = NULL,
        error_code = CASE status WHEN 'sending' THEN 'interrupted' ELSE error_code END, unsure = CASE status WHEN 'sending' THEN 1 ELSE unsure END WHERE status IN ('queued', 'sending')`)
    }
    // nor may a rule send again what went out after the backup: they come back off, and say why
    if (tables.some((t) => t.name === 'automation_rules')) copy.exec(`UPDATE automation_rules SET enabled = 0, paused = 'restored' WHERE enabled = 1`)
    // rewrites the file, so the deleted pages are not carried along
    copy.exec('VACUUM')
  } finally { copy.close() }
}

/** Copies of attached files made only to be opened by another program: they are not the library, and one from a backup would not have the Windows mark. */
const onlyOpened = (name: string): boolean => name.toLowerCase().startsWith(`attachments/${OPENED}/`)

function walk(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
}

/** Which sound files go in: all, none, or those it says yes to. */
type Audio = boolean | ((path: string) => boolean)
function filesFor(ctx: Ctx, audio: Audio): { path: string; name: string }[] {
  const wanted = (root: (typeof ROOTS)[number], path: string): boolean => root === 'attachments' || (typeof audio === 'function' ? audio(path) : audio)
  return ROOTS.filter((r) => r === 'attachments' || audio)
    .flatMap((root) => walk(ctx.paths[root]).filter((path) => wanted(root, path)).map((path) => ({ path, name: `${root}/${relative(ctx.paths[root], path).replace(/\\/g, '/')}` })))
    .filter((f) => !onlyOpened(f.name))
}

/** `undoes`: the copy made before a restore, which stays in this computer's own folder. */
export async function createBackup(ctx: Ctx, dest: string, opts: { audio: Audio; undoes?: boolean }, progress: Progress = () => {}): Promise<BackupResult> {
  const tmp = scratch(ctx)
  const part = `${dest}.part`
  let zip: ZipWriter | undefined
  try {
    const database = join(tmp, DATABASE)
    copyForBackup(ctx.db, database, !!opts.undoes)
    const files = filesFor(ctx, opts.audio)
    zip = new ZipWriter(part)
    const manifest: Info = { format: 'acai-backup', version: 1, createdAt: Date.now(), audio: !!opts.audio, dirs: { attachments: ctx.paths.attachments, audio: ctx.paths.audio } }
    zip.add(INFO, JSON.stringify(manifest))
    await zip.addStream(DATABASE, createReadStream(database), { compress: true, sizeHint: statSync(database).size })
    for (const [i, file] of files.entries()) {
      // a file deleted since the listing is left out
      if (!existsSync(file.path)) continue
      const size = statSync(file.path).size
      await zip.addStream(file.name, createReadStream(file.path), { compress: file.name.startsWith('attachments/') && size < 50_000_000, sizeHint: size })
      progress(i + 1, files.length)
    }
    zip.finish()
    renameSync(part, dest)
  } catch (e) {
    zip?.close()
    rmSync(part, { force: true })
    throw e
  } finally { removeTree(tmp) }
  const bytes = statSync(dest).size
  ctx.log.info('backup written', { bytes })
  return { path: dest, bytes }
}

function open(path: string): { zip: ZipReader; info: Info } {
  try {
    const zip = ZipReader.open(path, { entries: 500_000, total: 1_000_000_000_000 })
    const manifest = zip.find(INFO)
    if (!manifest || !zip.find(DATABASE)) throw new Error('not a backup')
    return { zip, info: info.parse(JSON.parse(zip.read(manifest, 1_000_000).toString('utf8'))) }
  } catch { throw new AppError('backup_invalid', 'This file is not an Açaí backup.') }
}

/** An error from the disk or from unpacking, as one that tells the person what is wrong. Others stay as they are. */
function explain(e: unknown): unknown {
  if (e instanceof AppError) return e
  const { code, errcode } = e as { code?: string; errcode?: number }
  // 13 is SQLite's "database or disk is full"
  if (code === 'ENOSPC' || errcode === 13) return new AppError('disk_full', 'There is not enough room on the disk. Nothing changed.')
  if (e instanceof ZipError || code?.startsWith('Z_')) return new AppError('backup_invalid', 'This backup is damaged. Nothing changed.')
  return e
}

/** Refuses a damaged database, or one written by a newer version of the app. */
function check(current: Db, path: string): { notes: number } {
  let copy: DatabaseSync | undefined
  try {
    copy = new DatabaseSync(path, { readOnly: true })
    const health = copy.prepare('PRAGMA quick_check').all() as { quick_check: string }[]
    if (health[0]?.quick_check !== 'ok') throw new AppError('backup_invalid', 'The database in this backup is damaged.')
    const known = new Set(current.all<{ id: string }>('SELECT id FROM _migrations').map((r) => r.id))
    const theirs = copy.prepare('SELECT id FROM _migrations').all() as { id: string }[]
    if (theirs.some((m) => !known.has(m.id))) throw new AppError('backup_newer', 'This backup was made by a newer version of Açaí. Update the app first.')
    return copy.prepare('SELECT COUNT(*) AS notes FROM notes WHERE trashed_at IS NULL').get() as { notes: number }
  } catch (e) {
    if (e instanceof AppError) throw e
    throw new AppError('backup_invalid', 'The database in this backup cannot be read.')
  } finally { copy?.close() }
}

export async function inspectBackup(ctx: Ctx, path: string): Promise<Omit<BackupPreview, 'token' | 'name'>> {
  const { zip, info: about } = open(path)
  const tmp = scratch(ctx)
  try {
    await zip.extract(zip.find(DATABASE)!, join(tmp, DATABASE))
    const { notes } = check(ctx.db, join(tmp, DATABASE))
    return { createdAt: about.createdAt, audio: about.audio, notes, returns: whatReturns(ctx, join(tmp, DATABASE), about, zip), copyBytes: copyBytes(ctx, copiedSound(zip, soundLeftOver(ctx, join(tmp, DATABASE)))) }
  } catch (e) { throw explain(e) } finally { removeTree(tmp) }
}

/**
 * What the backup holds that is no longer here. On the computer it was made on, that is what was deleted for good since,
 * so the person is told before it comes back. Elsewhere everything would be new, and there is nothing to tell.
 */
function whatReturns(ctx: Ctx, path: string, about: Info, zip: ZipReader): BackupPreview['returns'] {
  const { db } = ctx
  db.raw.prepare('ATTACH DATABASE ? AS restore').run(path)
  try {
    const count = (sql: string): number => db.get<{ n: number }>(`SELECT count(*) AS n FROM ${sql}`)!.n
    const known = about.dirs.attachments === ctx.paths.attachments || count('restore.notes r JOIN main.notes n ON n.id = r.id') > 0
    if (!known) return { notes: 0, transcripts: 0, chats: 0, people: 0, companies: 0, dictations: 0, audio: 0 }
    // the backup may be older than the feature
    const both = (table: string): boolean => ['main', 'restore'].every((schema) => count(`${schema}.sqlite_master WHERE type = 'table' AND name = '${table}'`) > 0)
    const gone = (table: string): number => count(`restore.${table} r WHERE NOT EXISTS (SELECT 1 FROM main.${table} m WHERE m.id = r.id)`)
    // lines that only repeat the other side are not asked about; an older backup does not know of them
    const shown = count("pragma_table_info('segments', 'restore') WHERE name = 'hidden'") ? 'AND r.hidden = 0' : ''
    return {
      notes: gone('notes'), chats: gone('chat_threads'), people: gone('people'), companies: gone('companies'), dictations: both('dictation_history') ? gone('dictation_history') : 0,
      transcripts: count(`(SELECT DISTINCT r.note_id FROM restore.segments r JOIN main.notes n ON n.id = r.note_id WHERE r.redacted = 0 ${shown} AND trim(r.text) <> ''
        AND NOT EXISTS (SELECT 1 FROM main.segments s WHERE s.id = r.id AND s.redacted = 0))`),
      audio: zip.entries.filter((e) => e.parts[0] === 'audio' && e.parts.length > 1 && !existsSync(join(ctx.paths.audio, ...e.parts.slice(1)))).length,
    }
  } finally { db.raw.exec('DETACH DATABASE restore') }
}

/** The sound files here that no note will show once this backup is in place: their notes, or their recordings, are not in it. */
function soundLeftOver(ctx: Ctx, path: string): Set<string> {
  const inside = (root: string, file: string): boolean => { const rel = relative(root, file); return !!rel && !rel.startsWith('..') && !isAbsolute(rel) }
  const copy = new DatabaseSync(path, { readOnly: true })
  try {
    const kept = new Set((copy.prepare('SELECT id FROM attachments').all() as { id: string }[]).map((r) => r.id))
    return new Set(ctx.db.all<{ id: string; path: string }>("SELECT id, path FROM attachments WHERE kind = 'audio'")
      .filter((r) => !kept.has(r.id) && ROOTS.some((root) => inside(ctx.paths[root], r.path))).map((r) => resolve(r.path)))
  } finally { copy.close() }
}

/** The sound that goes into the copy made before restoring: all of it when the backup brings sound of its own, otherwise what the restore removes. */
function copiedSound(zip: ZipReader, leftOver: Set<string>): Audio {
  return zip.entries.some((e) => e.parts[0] === 'audio' && e.parts.length > 1) || (leftOver.size > 0 && ((path) => leftOver.has(resolve(path))))
}
/** What that copy takes at most, since part of it is packed smaller. */
function copyBytes(ctx: Ctx, audio: Audio): number {
  const pages = ctx.db.get<{ n: number }>('SELECT page_count * page_size AS n FROM pragma_page_count, pragma_page_size')!.n
  return filesFor(ctx, audio).reduce((sum, f) => sum + (statSync(f.path, { throwIfNoEntry: false })?.size ?? 0), pages)
}

const changesOf = (db: Db): number => db.get<{ n: number }>('SELECT total_changes() AS n')!.n

/**
 * `guard` throws when the restore must not go on; it is asked again right before anything here changes. The database is
 * closed to changes from the start: what was written after the safety copy would be lost for good.
 */
export async function restoreBackup(ctx: Ctx, path: string, progress: Progress = () => {}, guard: () => void = () => {}): Promise<RestoreResult> {
  // the journal of an earlier restore says how to undo it, so it is settled before another one writes over it
  if (!recoverRestore(ctx)) throw new AppError('restore_incomplete', 'An earlier restore stopped halfway. Close other programs and restart Açaí.')
  const { zip, info: about } = open(path)
  const hold = ctx.db.hold(new AppError('restoring', 'A backup is being restored. Try again when it ends.'))
  let tmp = ''
  let safety = ''
  let done = false
  let keep = false
  try {
    tmp = scratch(ctx)
    const database = join(tmp, DATABASE)
    await zip.extract(zip.find(DATABASE)!, database)
    check(ctx.db, database)
    // everything is unpacked and verified before anything here changes
    const files = zip.entries.filter((e) => (ROOTS as readonly string[]).includes(e.parts[0]!) && e.parts.length > 1 && !onlyOpened(e.parts.join('/')))
    const total = files.length + 2
    for (const [i, entry] of files.entries()) {
      const staged = join(tmp, 'new', ...entry.parts)
      mkdirSync(dirname(staged), { recursive: true })
      await zip.extract(entry, staged)
      progress(i + 1, total)
    }

    const changes = changesOf(ctx.db)
    const leftOver = soundLeftOver(ctx, database)
    safety = safetyPath(ctx)
    // it gets its name only when the restore happens: an app killed before that leaves a part, which the next start removes
    await createBackup(ctx, `${safety}.part`, { audio: copiedSound(zip, leftOver), undoes: true })

    // from here to the end nothing waits, so nothing else can happen in between
    guard()
    // something that writes around the hold must not be lost either
    if (changesOf(ctx.db) !== changes) throw new AppError('restore_changed', 'Something changed meanwhile. Nothing was replaced.')
    const id = randomUUID()
    hold.write(() => {
      try {
        renameSync(`${safety}.part`, safety)
        swapIn(ctx, id, files.map((e, i) => {
          const [root, ...rest] = e.parts
          return { staged: join(tmp, 'new', ...e.parts), to: join(ctx.paths[root as (typeof ROOTS)[number]], ...rest), aside: join(tmp, 'old', String(i)) }
        }), safety, [...leftOver])
        replaceRows(ctx, database, about, id, isSafetyCopy(ctx, path))
      } catch (e) {
        ctx.log.warn('restore failed', { error: (e as { code?: string }).code ?? (e as Error).name })
        if (!recoverRestore(ctx)) {
          keep = true
          throw new AppError('restore_incomplete', 'The restore stopped halfway. Close other programs and restart Açaí to undo it.')
        }
        const known = explain(e)
        if (known instanceof AppError) throw known
        throw new AppError('restore_failed', 'The restore did not work: a file is in use or the disk is full. Nothing changed.')
      }
      done = true
      // records which copy undoes this restore, removes the sound nothing shows any more, and drops the journal
      recoverRestore(ctx)
    })
    pruneSafetyCopies(ctx, safety)
    progress(total, total)
    const { notes } = ctx.db.get<{ notes: number }>('SELECT COUNT(*) AS notes FROM notes WHERE trashed_at IS NULL')!
    ctx.log.info('backup restored', { notes, files: files.length })
    return { notes, safetyCopy: safety }
  } catch (e) {
    // after the restore an error is about something else, and what is here did change
    throw done ? e : explain(e)
  } finally {
    hold.release()
    // the copy made for a restore that changed nothing is only in the way
    if (safety && !done && !keep) for (const path of [safety, `${safety}.part`]) rmSync(path, { force: true })
    if (tmp && !keep) removeTree(tmp)
  }
}

/** Where the library as it was before restoring is kept, as a backup, so that restoring it undoes the restore. */
function safetyPath(ctx: Ctx): string {
  const dir = join(ctx.paths.userData, 'backups')
  mkdirSync(dir, { recursive: true })
  let path = join(dir, `before-restore-${stamp(Date.now())}.zip`)
  for (let n = 2; existsSync(path); n++) path = join(dir, `before-restore-${stamp(Date.now())}-${n}.zip`)
  return path
}

function safetyFiles(ctx: Ctx): { path: string; mtime: number; bytes: number }[] {
  const dir = join(ctx.paths.userData, 'backups')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => SAFETY_NAME.test(f)).map((f) => {
    const st = statSync(join(dir, f))
    return { path: join(dir, f), mtime: st.mtimeMs, bytes: st.size }
  })
}

export function safetyCopies(ctx: Ctx): { count: number; bytes: number } {
  const all = safetyFiles(ctx)
  return { count: all.length, bytes: all.reduce((sum, f) => sum + f.bytes, 0) }
}

/** A few are kept, and none younger than a month is removed. */
function pruneSafetyCopies(ctx: Ctx, latest: string): void {
  for (const f of safetyFiles(ctx).sort((a, b) => b.mtime - a.mtime).slice(SAFETY_KEEP)) {
    if (f.path !== latest && f.mtime < Date.now() - SAFETY_DAYS * 86_400_000) rmSync(f.path, { force: true })
  }
}

/** Half-written backups left by an app that was closed in the middle of one: only files with our names. */
export function removeParts(ctx: Ctx, now = Date.now()): void {
  // nobody else writes in our own folder, so nothing there is still being written, whatever its date says
  const places: [string, RegExp, number | null][] = [[join(ctx.paths.userData, 'backups'), SAFETY_NAME, null]]
  const auto = ctx.settings.get<string>('transfer.autoBackupDir')
  // another computer may be writing into a shared folder right now
  if (auto) places.push([auto, AUTO_NAME, 86_400_000])
  for (const [dir, name, age] of places) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.part') && name.test(f.replace(/(\.part)+$/, '')) && (age === null || statSync(join(dir, f)).mtimeMs <= now - age)) rmSync(join(dir, f), { force: true })
    }
  }
}

/** Whether a path is one of the copies this computer made before a restore. */
export function isSafetyCopy(ctx: Ctx, path: string): boolean {
  return SAFETY_NAME.test(basename(path)) && path === join(ctx.paths.userData, 'backups', basename(path)) && existsSync(path)
}

interface Move { to: string; aside: string; existed: boolean }

function move(from: string, to: string): void {
  try { renameSync(from, to) } catch (e) {
    if ((e as { code?: string }).code !== 'EXDEV') throw e
    copyFileSync(from, to)
    rmSync(from)
  }
}

/** Puts the restored files in place, keeping the ones they replace until the rows are in. `leftOver` is removed only after that. */
export function swapIn(ctx: Ctx, id: string, files: { staged: string; to: string; aside: string }[], safety = '', leftOver: string[] = []): void {
  const journal = join(ctx.paths.userData, JOURNAL)
  const moves: Move[] = files.map(({ to, aside }) => ({ to, aside, existed: existsSync(to) }))
  writeFileSync(`${journal}.part`, JSON.stringify({ id, moves, safety, leftOver }))
  renameSync(`${journal}.part`, journal)
  for (const [i, file] of files.entries()) {
    mkdirSync(dirname(file.to), { recursive: true })
    if (moves[i]!.existed) {
      mkdirSync(dirname(file.aside), { recursive: true })
      move(file.to, file.aside)
    }
    move(file.staged, file.to)
  }
}

/**
 * Settles a restore that stopped halfway: if its rows never reached the database, the files go back as they were; if
 * they did, the copy that undoes it is recorded, and otherwise removed. False when some file could not be put back yet; the journal stays.
 */
export function recoverRestore(ctx: Ctx): boolean {
  const path = join(ctx.paths.userData, JOURNAL)
  if (!existsSync(path)) return true
  const { id, moves, safety, leftOver = [] } = JSON.parse(readFileSync(path, 'utf8')) as { id: string; moves: Move[]; safety?: string; leftOver?: string[] }
  let ok = true
  if (ctx.db.get('SELECT 1 FROM transfer_restore WHERE id = :id', { id })) {
    if (safety) ctx.settings.set('transfer.safetyCopy', safety)
    for (const file of leftOver) {
      try { rmSync(file, { force: true }) } catch { ok = false; continue }
      // its folder too, when nothing else is in it
      try { rmdirSync(dirname(file)) } catch { /* it has other files */ }
    }
  } else {
    for (const m of [...moves].reverse()) {
      try {
        if (!m.existed) { if (existsSync(m.to)) rmSync(m.to) }
        // no copy aside means the original never left
        else if (existsSync(m.aside)) {
          rmSync(m.to, { force: true })
          move(m.aside, m.to)
        }
      } catch { ok = false }
    }
  }
  if (ok) {
    // undone: the library is what the copy made for this restore holds, so the copy is only taking room
    if (safety && !ctx.db.get('SELECT 1 FROM transfer_restore WHERE id = :id', { id }) && isSafetyCopy(ctx, safety)) rmSync(safety, { force: true })
    rmSync(path, { force: true })
  }
  return ok
}

interface Table { name: string; sql: string; virtual: boolean }
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`
/** a search index over another table's text, which can be rebuilt from it */
const outsideIndex = (sql: string): boolean => /^\s*CREATE\s+VIRTUAL/i.test(sql) && /\bfts5\b/i.test(sql) && /\bcontent\s*=\s*['"]?\w/i.test(sql)

function tablesOf(db: Db, schema: 'main' | 'restore'): Table[] {
  const all = db.all<{ name: string; sql: string | null }>(`SELECT name, sql FROM ${schema}.sqlite_master WHERE type = 'table'`)
    .map((t) => ({ name: t.name, sql: t.sql ?? '', virtual: /^\s*CREATE\s+VIRTUAL/i.test(t.sql ?? '') }))
  const virtual = all.filter((t) => t.virtual).map((t) => t.name)
  // search indexes keep their own tables, which are rebuilt rather than copied
  const shadow = (name: string): boolean => virtual.some((v) => name.startsWith(`${v}_`) && /^(data|idx|content|docsize|config)$/.test(name.slice(v.length + 1)))
  return all.filter((t) => !t.name.startsWith('sqlite_') && !shadow(t.name) && t.name !== '_migrations' && !LOCAL_TABLES.has(t.name))
}

function replaceRows(ctx: Ctx, path: string, about: Info, id: string, undoes: boolean): void {
  const { db } = ctx
  db.raw.prepare('ATTACH DATABASE ? AS restore').run(path)
  try {
    // deleting a note must not cascade while tables are being replaced one by one; checked at the end instead
    db.raw.exec('PRAGMA foreign_keys = OFF')
    db.tx(() => {
      const theirs = new Map(tablesOf(db, 'restore').map((t) => [t.name, t]))
      const mine = tablesOf(db, 'main')
      // a table the backup does not know yet (a newer feature) is left as it is
      const plain = mine.filter((t) => !t.virtual && theirs.get(t.name)?.virtual === false)
      const own = mine.filter((t) => t.virtual && theirs.get(t.name)?.virtual && /\bfts5\b/i.test(t.sql) && !/\bcontent\s*=/i.test(t.sql))
      const columns = (schema: string, table: string) => db.all<{ name: string; type: string; pk: number }>(`PRAGMA ${schema}.table_info(${quote(table)})`)
      const keep = (t: Table): string => (t.name === 'settings' ? `WHERE NOT ${LOCAL_SETTINGS}` : '')
      for (const t of [...plain, ...own]) db.raw.exec(`DELETE FROM main.${quote(t.name)} ${keep(t)}`)
      for (const t of [...plain, ...own]) {
        const there = new Set(columns('restore', t.name).map((c) => c.name))
        const here = columns('main', t.name)
        const shared = here.filter((c) => there.has(c.name)).map((c) => quote(c.name))
        // row ids are carried over unless a column already is the row id. Not those of settings, which are found by
        // their key: a restored row with the number of one that stays here would take its place
        const rowid = t.name !== 'settings' && !/WITHOUT\s+ROWID/i.test(t.sql) && !(here.filter((c) => c.pk).length === 1 && here.some((c) => c.pk && /^integer$/i.test(c.type)))
        const list = [...(rowid ? ['rowid'] : []), ...shared].join(', ')
        db.raw.exec(`INSERT OR REPLACE INTO main.${quote(t.name)} (${list}) SELECT ${list} FROM restore.${quote(t.name)} ${keep(t)}`)
      }
      db.run(`DELETE FROM settings WHERE key IN ${OFF_SETTINGS}`)
      if (undoes) {
        // what is here is newer than the copy, so it stays
        const there = new Set(columns('restore', UNCONFIRMED).map((c) => c.name))
        const list = columns('main', UNCONFIRMED).filter((c) => there.has(c.name)).map((c) => quote(c.name)).join(', ')
        if (list) db.raw.exec(`INSERT OR IGNORE INTO main.${UNCONFIRMED} (${list}) SELECT ${list} FROM restore.${UNCONFIRMED}`)
      }
      for (const t of mine.filter((t) => outsideIndex(t.sql))) {
        db.raw.exec(`INSERT INTO ${quote(t.name)}(${quote(t.name)}) VALUES ('rebuild')`)
      }
      movePaths(ctx, about)
      // Links stay as they are here, but their pages may show newer text than the notes now have. Marked in the same
      // step, so that nothing is published by itself, not even after a crash. See `share/links.ts`.
      if (db.get("SELECT 1 FROM pragma_table_info('share_links') WHERE name = 'program'")) db.run("UPDATE share_links SET older = 7, given = 0, carried = 0, program = 0, waited = 0, elsewhere = (elsewhere = 1), agreed = ''")
      // the same for shared folders, see `shared-folders/sync.ts`
      if (db.get("SELECT 1 FROM pragma_table_info('team_folders') WHERE name = 'restored'")) db.run('UPDATE team_folders SET restored = 1')
      db.run('DELETE FROM transfer_restore')
      db.run('INSERT INTO transfer_restore (id) VALUES (:id)', { id })
      // rows that now point at nothing (from tables the backup did not have) are removed
      for (let round = 0; round < 5; round++) {
        const orphans = db.all<{ table: string; rowid: number | null }>('PRAGMA main.foreign_key_check')
        if (!orphans.length) return
        for (const o of orphans) if (o.rowid !== null) db.run(`DELETE FROM main.${quote(o.table)} WHERE rowid = :rowid`, { rowid: o.rowid })
      }
      throw new AppError('backup_invalid', 'The data in this backup does not fit together.')
    })
  } finally {
    db.raw.exec('PRAGMA foreign_keys = ON')
    db.raw.exec('DETACH DATABASE restore')
  }
}

/** Attachment paths are absolute: point them at this computer's folders, and never outside them. */
function movePaths(ctx: Ctx, about: Info): void {
  const flat = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
  for (const row of ctx.db.all<{ id: string; note_id: string; path: string }>('SELECT id, note_id, path FROM attachments')) {
    const old = flat(row.path)
    const root = ROOTS.find((r) => old.toLowerCase().startsWith(`${flat(about.dirs[r]).toLowerCase()}/`))
    const rest = root ? old.slice(flat(about.dirs[root]).length + 1).split('/') : []
    const safe = rest.length > 0 && rest.every((p) => p && p !== '.' && p !== '..' && !p.includes(':'))
    const path = root && safe ? join(ctx.paths[root], ...rest) : join(ctx.paths.attachments, 'missing', row.id.replace(/[^\w-]/g, '_'))
    if (path !== row.path) ctx.db.run('UPDATE attachments SET path = :path WHERE id = :id', { id: row.id, path })
  }
}

/** Runs the automatic backup when it is on and due. Errors are kept for the settings page, never thrown. */
export async function autoBackup(ctx: Ctx, now = Date.now()): Promise<boolean> {
  const dir = ctx.settings.get<string>('transfer.autoBackupDir')
  if (!ctx.settings.get<boolean>('transfer.autoBackup') || !dir) return false
  const every = ctx.settings.get<number>('transfer.autoBackupEveryDays') * 86_400_000
  // five minutes of slack, or a daily backup would slip an hour every day
  if (now - ctx.settings.get<number>('transfer.lastAutoBackupAt') < every - 300_000) return false
  try {
    if (!existsSync(dir)) {
      ctx.settings.set('transfer.autoBackupError', 'missing_folder')
      return false
    }
    await createBackup(ctx, join(dir, `acai-backup-auto-${stamp(now)}.zip`), { audio: false })
    ctx.settings.set('transfer.lastAutoBackupAt', now)
    ctx.settings.set('transfer.autoBackupError', '')
    // only files this feature named are ever removed
    const old = readdirSync(dir).filter((f) => AUTO_NAME.test(f)).sort().reverse().slice(ctx.settings.get<number>('transfer.autoBackupKeep'))
    for (const f of old) rmSync(join(dir, f), { force: true })
    return true
  } catch (e) {
    ctx.log.warn('automatic backup failed', { error: (e as { code?: string }).code ?? (e as Error).name })
    ctx.settings.set('transfer.autoBackupError', 'failed')
    return false
  }
}
