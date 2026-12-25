import { randomBytes, randomInt } from 'node:crypto'
import { AppError } from '@shared/contract'
import type { McpCall, McpProgram, McpRequest } from '@shared/contracts/mcp'
import type { Id } from '@shared/types'
import { fromJson, newId, type Migration } from '../../core/db'
import type { Ctx, Services } from '../../core/module'
import { sameToken } from './http'

/** `note_id` is no foreign key: a restore removes the rows that point at notes the backup lacks, and what was asked for stays on the list. */
export const PROGRAMS_MIGRATION: Migration = {
  id: 'api/002-programs',
  sql: `CREATE TABLE api_programs (id TEXT PRIMARY KEY, name TEXT NOT NULL, writes INTEGER NOT NULL DEFAULT 0, last_at INTEGER);
    -- rows with the same request came together
    CREATE TABLE api_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, request INTEGER NOT NULL, program TEXT NOT NULL, tool TEXT NOT NULL, note_id TEXT, words TEXT NOT NULL, filters TEXT NOT NULL, at INTEGER NOT NULL, outcome TEXT NOT NULL);
    CREATE INDEX api_requests_by_program ON api_requests(program, request);`,
}
/** requests kept for each program; one that carries many counts once, and no program pushes out what another asked for */
const KEEP = 500
/** what one program may ask for in a minute: enough for real work, not for a loop that would fill the list */
export const PER_MINUTE = 300

export const newToken = (): string => `acai_${randomBytes(32).toString('base64url')}`
const keyOf = (id: Id): string => `mcp.key.${id}`

type Mask = ReturnType<Services['privacy']['markers']>
interface Row { id: string; name: string; writes: number; last_at: number | null }
interface CallRow { id: number; request: number; program: string; tool: McpCall['tool']; note_id: string | null; title: string | null; words: string; filters: string; at: number; outcome: McpCall['outcome'] }
const programOf = (r: Row): McpProgram => ({ id: r.id, name: r.name, writes: !!r.writes, lastAt: r.last_at })

/** One thing asked for, as it is written down. */
export interface Asked { tool: McpCall['tool']; note: Id | null; words: string; filters: McpCall['filters']; outcome: McpCall['outcome'] }

/** The assistants the person let in, each with a key of its own, and what each one asked for. */
export class Programs {
  /** the markers each program was given in place of sensitive values, gone when the app closes */
  private masks = new Map<Id, Mask>()
  private pace = new Map<Id, number[]>()
  private taken = 0
  constructor(private ctx: Ctx, private tell: (what: 'programs' | 'requests') => void) {}

  list(): McpProgram[] { return this.ctx.db.all<Row>('SELECT * FROM api_programs ORDER BY rowid').map(programOf) }
  add(name: string): McpProgram {
    if (this.list().some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new AppError('mcp_name_taken', 'There is already a program with this name.')
    const id = newId()
    try { this.ctx.secrets.set(keyOf(id), newToken()) } catch { throw new AppError('mcp_no_keystore', 'The system key store is not available.') }
    this.ctx.db.run('INSERT INTO api_programs (id, name) VALUES (:id, :name)', { id, name })
    this.tell('programs')
    return { id, name, writes: false, lastAt: null }
  }
  allowWrites(id: Id, writes: boolean): void { this.ctx.db.run('UPDATE api_programs SET writes = :writes WHERE id = :id', { id, writes: writes ? 1 : 0 }); this.tell('programs') }
  remove(id: Id): void {
    this.ctx.secrets.delete(keyOf(id))
    this.ctx.db.run('DELETE FROM api_programs WHERE id = :id', { id })
    this.masks.delete(id); this.pace.delete(id)
    this.tell('programs')
  }
  token(id: Id): string {
    const token = this.ctx.secrets.get(keyOf(id))
    if (!token) throw new AppError('mcp_key_gone', 'The key of this program is gone. Remove it and add it again.')
    return token
  }
  /** Whose key this is. */
  who(given: string): McpProgram | null {
    let found: McpProgram | null = null
    for (const p of this.list()) { const key = this.ctx.secrets.get(keyOf(p.id)); if (key && sameToken(given, key)) found = p }
    return found
  }
  /** Lasts from one request to the next, so that a marker the program was given can be put back. No two programs, nor the same one after a restart, count from the same number. */
  mask(id: Id): Mask {
    const known = this.masks.get(id) ?? this.ctx.use('privacy').markers(randomInt(1_000_000, 90_000_000))
    this.masks.set(id, known)
    return known
  }
  /** Whether it may ask for this many things now. */
  paced(id: Id, calls: number): boolean {
    const now = Date.now(), recent = (this.pace.get(id) ?? []).filter((at) => at > now - 60_000)
    const ok = recent.length + calls <= PER_MINUTE
    this.pace.set(id, ok ? [...recent, ...Array<number>(calls).fill(now)] : recent)
    return ok
  }

  /** The number of a new request, taken at once: its calls are written down as they end, which may be after those of a later one. */
  begin(): number { return (this.taken = Math.max(this.taken, this.ctx.db.get<{ n: number }>('SELECT coalesce(max(request), 0) AS n FROM api_requests')!.n) + 1) }
  /** Written down for the person to see here, and nowhere else: never in the log file. */
  asked(request: number, by: McpProgram, a: Asked): void {
    const { db } = this.ctx, at = Date.now()
    db.run('INSERT INTO api_requests (request, program, tool, note_id, words, filters, at, outcome) VALUES (:request, :program, :tool, (SELECT id FROM notes WHERE id = :note), :words, :filters, :at, :outcome)',
      { request, program: by.name, tool: a.tool, note: a.note, words: a.words.slice(0, 200), filters: JSON.stringify(a.filters), at, outcome: a.outcome })
    db.run('DELETE FROM api_requests WHERE program = :program AND request <= (SELECT DISTINCT request FROM api_requests WHERE program = :program ORDER BY request DESC LIMIT 1 OFFSET :keep)', { program: by.name, keep: KEEP })
    db.run('UPDATE api_programs SET last_at = :at WHERE id = :id', { id: by.id, at })
    this.tell('requests')
  }
  requests(): McpRequest[] {
    const folders = new Map(this.ctx.use('notes').folders().map((f) => [f.id, f.name]))
    const out: McpRequest[] = []
    for (const r of this.ctx.db.all<CallRow>('SELECT r.*, n.title FROM api_requests r LEFT JOIN notes n ON n.id = r.note_id AND n.trashed_at IS NULL ORDER BY r.request DESC, r.id')) {
      const filters = fromJson<McpCall['filters']>(r.filters, {})
      const call: McpCall = {
        tool: r.tool, note: r.note_id && r.title !== null ? { id: r.note_id, title: r.title } : null, words: r.words, outcome: r.outcome,
        filters: { ...filters, ...(filters.folder ? { folder: folders.get(filters.folder) ?? '' } : {}) },
      }
      const same = out.at(-1)
      if (same?.id === r.request) same.calls.push(call); else out.push({ id: r.request, program: r.program, at: r.at, calls: [call] })
    }
    return out
  }
  forget(): void { this.ctx.db.run('DELETE FROM api_requests'); this.tell('requests') }
}
