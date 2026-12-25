import { rmSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { RETENTION_DAYS, type Retention, type RetentionImpact, type RetentionKind } from '@shared/contracts/privacy'
import type { Id } from '@shared/types'
import type { Db } from '../../core/db'
import { markExpired } from '../../material'
import { prune, totalBytes, walk, type FileInfo } from './files'

export interface RetentionDeps {
  db: Db
  audioDir: string
  attachmentsDir: string
  /** the note the recorder is on right now, whatever its stored status says */
  recordingNote(): Id | null
  now(): number
  /** called just before the transcripts of these notes are deleted */
  expiring(noteIds: Id[]): void
}
export interface Purge extends RetentionImpact { noteIds: Id[]; failed: number }

const NOTHING: Purge = { count: 0, notes: 0, bytes: 0, noteIds: [], failed: 0 }
const cutoff = (deps: RetentionDeps, period: Retention): number => deps.now() - RETENTION_DAYS[period] * 86_400_000

/** A note left "recording" or "processing" by a crash must not be kept for ever. */
const STUCK_AFTER = 86_400_000

/** Notes that are being recorded or processed; retention leaves them alone. */
function busy(deps: RetentionDeps): Set<Id> {
  const ids = new Set(deps.db.all<{ id: string }>(`SELECT id FROM notes WHERE status IN ('recording', 'paused', 'processing') AND updated_at > :since`, { since: deps.now() - STUCK_AFTER }).map((r) => r.id))
  const current = deps.recordingNote()
  if (current) ids.add(current)
  return ids
}

/** A note's age counts from the latest of its creation and its recording. */
function oldTranscripts(deps: RetentionDeps, period: Retention) {
  const skip = busy(deps)
  return deps.db.all<{ noteId: string; count: number; bytes: number }>(`SELECT s.note_id AS noteId, COUNT(*) AS count, SUM(LENGTH(CAST(s.text AS BLOB))) AS bytes
    FROM segments s JOIN notes n ON n.id = s.note_id WHERE MAX(n.created_at, COALESCE(n.started_at, 0), COALESCE(n.ended_at, 0)) < :cutoff GROUP BY s.note_id`,
  { cutoff: cutoff(deps, period) }).filter((r) => !skip.has(r.noteId))
}

/** Sound kept among the other files of a note, where an import used to put it. */
async function strayAudio(deps: RetentionDeps): Promise<(FileInfo & { noteId: Id })[]> {
  const out: (FileInfo & { noteId: Id })[] = []
  for (const { noteId, path } of deps.db.all<{ noteId: Id; path: string }>("SELECT note_id AS noteId, path FROM attachments WHERE kind = 'audio'")) {
    const rel = relative(deps.attachmentsDir, path)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
    const s = await stat(path).catch(() => null)
    if (s?.isFile()) out.push({ path, rel, bytes: s.size, mtime: s.mtimeMs, noteId })
  }
  return out
}

/** Audio is aged by file time. A file whose path names a busy note is never old. */
async function oldAudio(deps: RetentionDeps, period: Retention): Promise<{ old: FileInfo[] }> {
  const all = await walk(deps.audioDir)
  const stray = await strayAudio(deps)
  const skip = [...busy(deps)]
  // While a note is busy and no file says it is that note's, any old file could be: leave them all for a later run.
  const unsure = !skip.every((id) => all.some((f) => f.rel.includes(id)))
  const before = cutoff(deps, period)
  return { old: [
    ...(unsure ? [] : all.filter((f) => f.mtime < before && !skip.some((id) => f.rel.includes(id)))),
    ...stray.filter((f) => f.mtime < before && !skip.includes(f.noteId)),
  ] }
}

export async function impact(deps: RetentionDeps, kind: RetentionKind, period: Retention): Promise<RetentionImpact> {
  if (period === 'never') return { count: 0, notes: 0, bytes: 0 }
  if (kind === 'audio') { const { old } = await oldAudio(deps, period); return { count: old.length, notes: 0, bytes: totalBytes(old) } }
  const rows = oldTranscripts(deps, period)
  return { count: rows.reduce((n, r) => n + r.count, 0), notes: rows.length, bytes: totalBytes(rows) }
}

export async function purge(deps: RetentionDeps, kind: RetentionKind, period: Retention): Promise<Purge> {
  if (period === 'never') return NOTHING
  return kind === 'audio' ? purgeAudio(deps, period) : purgeTranscripts(deps, period)
}

function purgeTranscripts(deps: RetentionDeps, period: Retention): Purge {
  const rows = oldTranscripts(deps, period)
  if (!rows.length) return NOTHING
  const noteIds = rows.map((r) => r.noteId)
  const { db } = deps
  deps.expiring(noteIds)
  // the words are still in the file until `scrub` runs, which the caller schedules
  db.tx(() => {
    db.run('DELETE FROM segments WHERE note_id IN (SELECT value FROM json_each(:ids))', { ids: JSON.stringify(noteIds) })
    markExpired(db, noteIds, deps.now())
  })
  return { count: rows.reduce((n, r) => n + r.count, 0), notes: rows.length, bytes: totalBytes(rows), noteIds, failed: 0 }
}

async function purgeAudio(deps: RetentionDeps, period: Retention): Promise<Purge> {
  const { old } = await oldAudio(deps, period)
  const gone: FileInfo[] = []
  let failed = 0
  for (const f of old) {
    try { rmSync(f.path, { force: true }); gone.push(f); prune(deps.audioDir, f.path); prune(deps.attachmentsDir, f.path) } catch { failed++ }
  }
  return { count: gone.length, notes: 0, bytes: totalBytes(gone), noteIds: [], failed }
}
