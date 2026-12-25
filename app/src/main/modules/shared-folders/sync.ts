import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { AppError } from '@shared/contract'
import type { NoteDetail } from '@shared/contracts/notes'
import type { SharedFolder } from '@shared/contracts/shared-folders'
import type { FolderNote, FolderNoteState, FolderPerson, TeamFolder } from '../../../../../server/src/protocol'
import { fromJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { cleanDoc, fingerprint, outgoing, same, withNames } from './content'
import * as shapes from './shapes'

interface Scope { server: string; userId: string }
interface FolderRow {
  server: string; user_id: string; remote_id: string; folder_id: string; workspace_id: string; name: string
  role: TeamFolder['role']; visibility: TeamFolder['visibility']; owner: string; people: string; created: number
  rev: number; wanted: string | null; unmade: number; stopping: number
  /** the most open of what was sent and never answered, with the highest `rev` among it: the server may have it, or get it yet */
  reach: string | null
  /** 1 from a restore until `settleRestore` has looked at the notes; `held`: local ids whose text goes nowhere until the person edits or sends them */
  restored: number; held: string
}
/** Who the owner wants in a folder. `rev` puts the requests in order, however they arrive. */
interface Wanted { name: string; visibility: TeamFolder['visibility']; people: FolderPerson[]; rev: number }
type Who = Pick<Wanted, 'visibility' | 'people'>
export interface NoteRow {
  server: string; user_id: string; remote_id: string; remote_note: string; note_id: string; version: number; hash: string; received: number; dismissed: number
}

/** A note being recorded or written up is left alone until it settles. */
const BUSY = new Set(['recording', 'paused', 'processing'])
/** Answers that say the server did nothing with a request and will not. Anything else may or may not have been done. */
const TURNED_DOWN = new Set(['server_not_a_member', 'server_forbidden', 'server_not_found', 'server_invalid_input', 'server_too_large', 'server_folder_stopped'])
/** Errors that mean the whole pass has to stop. */
const GIVE_UP = new Set(['server_offline', 'server_sign_in', 'closing', 'restoring'])
const code = (e: unknown): string => (e instanceof AppError ? e.code : 'internal')
const path = (folder: string, note?: string): string => `/api/v1/folders/${encodeURIComponent(folder)}${note ? `/notes/${encodeURIComponent(note)}` : ''}`

/**
 * Keeps local folders in step with shared ones. Each mapped note remembers the server version it last matched and a
 * fingerprint of its words then, which tells apart "I changed it", "they changed it" and both.
 *
 * An answer can be lost or come late, so what the person asked for (share, change who has access, stop) is written
 * down first, sent until the server confirms it, and safe to send again. Until then the screen shows whichever of
 * before and after lets more people in, and stopping wins over everything else.
 */
export class FolderSync {
  private queue: Promise<unknown> = Promise.resolve()
  /** why the server turned something down in the pass under way */
  private refused: string | null = null
  private closed = false
  private library = 0
  /** notes filed by themselves that are not sent yet, and until when */
  private fresh = new Map<string, number>()
  constructor(private ctx: Ctx, private untitled: () => { note: string; mine: string }) {}

  /** The app is closing: what is on its way is sorted out the next time it opens. */
  close(): void { this.closed = true }
  /** The notes and what was known of them on the server are others now: a pass under way must not act on the old ones. */
  restored(): void { this.library++; this.settleRestore() }

  /**
   * A backup put the notes back while the folders stayed as they are now. All of them are held: nothing they say goes to other
   * people until the person edits it, also when the server has the same, since what is written there next may not be the
   * person's. They still take what is newer there.
   */
  settleRestore(): void {
    for (const row of this.ctx.db.all<FolderRow>('SELECT * FROM team_folders WHERE restored = 1')) {
      const scope = { server: row.server, userId: row.user_id }
      const local = this.notes.folders().find((x) => x.id === row.folder_id)
      this.ctx.db.tx(() => {
        // the old name of the folder here is not a new name for everyone
        if (local && local.name !== row.name) this.notes.saveFolder({ id: local.id, name: row.name })
        this.set(scope, row.remote_id, { restored: 0, held: JSON.stringify(this.inside(row.folder_id)) })
      })
    }
  }
  /** Notes directly in a folder with words the server never confirmed. */
  private unconfirmed(scope: Scope, remoteId: string, folderId: string): string[] {
    const known = new Map(this.noteRows(scope, remoteId).map((m) => [m.note_id, m]))
    return this.inside(folderId).filter((id) => { const m = known.get(id); return !m || m.version === 0 || fingerprint(this.notes.get(id)) !== m.hash })
  }
  /** What is directly in the folder, not in folders inside it. */
  private inside(folderId: string): string[] {
    return this.notes.list({ folderId, limit: 5000 }).filter((n) => n.folderIds.includes(folderId)).map((n) => n.id)
  }
  /** The held notes whose words are not in the folder, which is what the person has to know. */
  private heldBack(r: FolderRow): string[] {
    const held = new Set(this.held(r))
    return held.size ? this.unconfirmed({ server: r.server, userId: r.user_id }, r.remote_id, r.folder_id).filter((id) => held.has(id)) : []
  }
  private held(r: FolderRow): string[] { return fromJson<string[]>(r.held, []) }
  /** The person edited a note or asked for it to be sent: it goes like any other. Without a note, all of a folder's. */
  release(noteId: string | null, remoteId?: string): void {
    for (const row of this.ctx.db.all<FolderRow>("SELECT * FROM team_folders WHERE held <> '[]'")) {
      if (remoteId && row.remote_id !== remoteId) continue
      this.set({ server: row.server, userId: row.user_id }, row.remote_id, { held: JSON.stringify(noteId === null ? [] : this.held(row).filter((id) => id !== noteId)) })
    }
  }

  /** One request for this account. Another one may have signed in meanwhile, and its token must not decide about these folders. */
  private async ask<T>(scope: Scope, method: string, at: string, body?: unknown, shape?: z.ZodType<T>): Promise<T> {
    const library = this.library, now = this.scope()
    if (this.closed) throw new AppError('closing', 'The app is closing.')
    if (now?.server !== scope.server || now.userId !== scope.userId) throw new AppError('server_sign_in', 'The account changed.')
    try { return await this.server.request(method, at, body, shape) } finally {
      if (this.closed) throw new AppError('closing', 'The app is closing.')
      if (library !== this.library) throw new AppError('restoring', 'The library was replaced.')
    }
  }

  /** One thing at a time. */
  serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  private get notes() { return this.ctx.use('notes') }
  private get server() { return this.ctx.use('server') }

  private scope(): Scope | null {
    const user = this.server.user(), server = this.server.url()
    return user && server ? { server, userId: user.id } : null
  }

  private folderRows(scope: Scope): FolderRow[] {
    return this.ctx.db.all<FolderRow>('SELECT * FROM team_folders WHERE server = :server AND user_id = :userId ORDER BY name COLLATE NOCASE', { ...scope })
  }
  private noteRows(scope: Scope, remoteId: string): NoteRow[] {
    return this.ctx.db.all<NoteRow>('SELECT * FROM team_notes WHERE server = :server AND user_id = :userId AND remote_id = :remoteId', { ...scope, remoteId })
  }
  hold(noteId: string, ms: number): void { this.fresh.set(noteId, Date.now() + ms) }
  /** A note was taken back out of these folders: it is held no longer, and the answer names those it had already been sent to. */
  unfiled(noteId: string, folderIds: string[]): string[] {
    this.fresh.delete(noteId)
    const scope = this.scope()
    if (!scope) return []
    const sent = this.ctx.db.all<{ folder_id: string }>(`SELECT f.folder_id FROM team_notes n JOIN team_folders f ON f.server = n.server AND f.user_id = n.user_id AND f.remote_id = n.remote_id
      WHERE n.server = :server AND n.user_id = :userId AND n.note_id = :noteId AND n.dismissed != 1`, { ...scope, noteId })
    return sent.map((r) => r.folder_id).filter((id) => folderIds.includes(id))
  }
  /** Where a local note lives on the server, if it is in a shared folder. */
  placement(noteId: string): NoteRow | undefined {
    const scope = this.scope()
    if (!scope) return undefined
    return this.ctx.db.get<NoteRow>(`SELECT * FROM team_notes WHERE server = :server AND user_id = :userId AND note_id = :noteId AND dismissed != 1
      AND EXISTS (SELECT 1 FROM team_folders f WHERE f.server = team_notes.server AND f.user_id = team_notes.user_id AND f.remote_id = team_notes.remote_id) LIMIT 1`, { ...scope, noteId })
  }
  localNote(remoteId: string, remoteNote: string): string | null {
    const scope = this.scope()
    if (!scope) return null
    return this.ctx.db.get<{ note_id: string }>('SELECT note_id FROM team_notes WHERE server = :server AND user_id = :userId AND remote_id = :remoteId AND remote_note = :remoteNote',
      { ...scope, remoteId, remoteNote })?.note_id ?? null
  }

  /** Folders of this account, and those still shared through one that is not signed in now. */
  list(): SharedFolder[] {
    const scope = this.scope()
    const rows = this.ctx.db.all<FolderRow>('SELECT * FROM team_folders ORDER BY name COLLATE NOCASE')
    return rows.map((r) => this.view(r, r.server !== scope?.server || r.user_id !== scope.userId))
  }

  private view(r: FolderRow, away = false): SharedFolder {
    const wanted = fromJson<Wanted | null>(r.wanted, null)
    const confirmed: Who = { visibility: r.visibility, people: fromJson<FolderPerson[]>(r.people, []) }
    const sent = fromJson<Who | null>(r.reach, null)
    // everything the server may have, or be sent yet
    const states = [...(r.unmade && wanted ? [] : [confirmed]), ...(wanted ? [wanted] : []), ...(sent ? [sent] : [])]
    return {
      id: r.remote_id, folderId: r.folder_id, workspaceId: r.workspace_id, name: wanted?.name ?? r.name, role: r.role, owner: r.owner,
      ...states.slice(1).reduce(moreOpen, { visibility: states[0]!.visibility, people: states[0]!.people }),
      pending: r.stopping ? 'stop' : r.unmade ? 'create' : wanted ? 'change' : null,
      wanted: wanted && { visibility: wanted.visibility, people: wanted.people },
      leaving: this.leaving(r), held: this.heldBack(r), away,
    }
  }

  /** Notes taken out here that the server has not confirmed to be gone. */
  private leaving(r: FolderRow): string[] {
    if (r.role === 'viewer') return []
    const mapped = this.noteRows({ server: r.server, userId: r.user_id }, r.remote_id).filter((m) => m.dismissed !== 1 && (r.role === 'owner' || !m.received))
    if (!mapped.length) return []
    const inside = new Set(this.inside(r.folder_id))
    return mapped.filter((m) => !inside.has(m.note_id)).map((m) => m.note_id)
  }

  private row(scope: Scope, remoteId: string): FolderRow | undefined {
    return this.ctx.db.get<FolderRow>('SELECT * FROM team_folders WHERE server = :server AND user_id = :userId AND remote_id = :remoteId', { ...scope, remoteId })
  }

  private find(id: string): { scope: Scope; row: FolderRow } {
    const scope = this.scope()
    const row = scope && this.row(scope, id)
    if (!scope || !row) throw new AppError('server_not_found', 'This shared folder is gone.')
    return { scope, row }
  }

  /** What the server says the folder is. A request of mine that it includes is no longer waited for. */
  private save(scope: Scope, f: TeamFolder, folderId: string, created: boolean): FolderRow {
    this.ctx.db.run(`INSERT INTO team_folders (server, user_id, remote_id, folder_id, workspace_id, name, role, visibility, owner, people, created, rev)
      VALUES (:server, :userId, :remoteId, :folderId, :workspaceId, :name, :role, :visibility, :owner, :people, :created, :rev)
      ON CONFLICT(server, user_id, remote_id) DO UPDATE SET folder_id = excluded.folder_id, workspace_id = excluded.workspace_id, name = excluded.name,
        role = excluded.role, visibility = excluded.visibility, owner = excluded.owner, people = excluded.people, created = excluded.created, rev = excluded.rev,
        unmade = 0, wanted = CASE WHEN json_extract(wanted, '$.rev') <= excluded.rev THEN NULL ELSE wanted END,
        reach = CASE WHEN json_extract(reach, '$.rev') <= excluded.rev THEN NULL ELSE reach END`,
    { ...scope, remoteId: f.id, folderId, workspaceId: f.workspaceId, name: f.name, role: f.role, visibility: f.visibility, owner: f.owner, people: JSON.stringify(f.people), created, rev: f.rev })
    return this.row(scope, f.id)!
  }

  private set(scope: Scope, remoteId: string, set: { wanted?: string | null; unmade?: number; stopping?: number; reach?: string | null; restored?: number; held?: string }): void {
    for (const [column, value] of Object.entries(set)) {
      this.ctx.db.run(`UPDATE team_folders SET ${column} = :value WHERE server = :server AND user_id = :userId AND remote_id = :remoteId`, { ...scope, remoteId, value })
    }
  }

  /** Writes down what the owner wants, before anything is sent. */
  private want(scope: Scope, row: FolderRow, change: Omit<Wanted, 'rev'>): FolderRow {
    const rev = Math.max(Date.now(), row.rev + 1, (fromJson<Wanted | null>(row.wanted, null)?.rev ?? 0) + 1)
    this.set(scope, row.remote_id, { wanted: JSON.stringify({ ...change, rev }) })
    return this.row(scope, row.remote_id)!
  }

  /**
   * Sends what the owner wants, which creates the folder when it is not there. Null while the server has not
   * confirmed it. Throws when the server turns it down, and then nothing was done.
   */
  private async send(scope: Scope, row: FolderRow): Promise<TeamFolder | null> {
    const wanted = fromJson<Wanted | null>(row.wanted, null)
    if (!wanted) return null
    const before = fromJson<Wanted | null>(row.reach, null)
    this.set(scope, row.remote_id, { reach: JSON.stringify({ ...(before ? moreOpen(before, wanted) : wanted), rev: wanted.rev }) })
    try {
      const f = await this.ask(scope, 'PUT', `/api/v1/workspaces/${encodeURIComponent(row.workspace_id)}/folders/${encodeURIComponent(row.remote_id)}`, wanted, shapes.folder)
      this.save(scope, f, row.folder_id, !!row.created)
      return f
    } catch (e) {
      if (!TURNED_DOWN.has(code(e))) {
        this.refused = code(e)
        return null
      }
      // this one did nothing, but an earlier one without an answer may have, or may yet
      this.set(scope, row.remote_id, { reach: row.reach })
      const now = this.row(scope, row.remote_id)
      // asked for something else since: that is sent next
      if (now && fromJson<Wanted | null>(now.wanted, null)?.rev !== wanted.rev) throw e
      if (row.unmade) before ? this.set(scope, row.remote_id, { stopping: 1 }) : this.forgetFolder(scope, row)
      else if (before && now) this.want(scope, now, { name: now.name, visibility: now.visibility, people: fromJson<FolderPerson[]>(now.people, []) })
      else this.set(scope, row.remote_id, { wanted: null })
      throw e
    }
  }

  /** Stopping removes the folder from the server by its id, also when the request that creates it is still on its way. */
  private async finishStop(scope: Scope, remoteId: string): Promise<void> {
    const row = this.row(scope, remoteId)
    if (!row?.stopping) return
    try {
      await this.ask(scope, 'DELETE', path(remoteId))
    } catch (e) {
      // no longer mine to stop
      if (code(e) === 'server_forbidden') { this.set(scope, remoteId, { stopping: 0 }); throw e }
      // the server answers "not found" only to someone who left the workspace, whose folders passed to somebody else
      if (code(e) === 'server_not_found' && await this.outside(scope, row)) { this.drop(scope, row); throw new AppError('server_forbidden', 'This folder is no longer yours.') }
      // not confirmed: kept, shown as such, and tried again
      this.refused = code(e)
      return
    }
    // my own folder: everything stays here
    this.forgetFolder(scope, row)
  }

  /** Whether the person is no longer in the folder's workspace, as far as the server says. */
  private async outside(scope: Scope, row: FolderRow): Promise<boolean> {
    try { await this.server.refresh() } catch { return false }
    const now = this.scope()
    return now?.server === scope.server && now.userId === scope.userId && !this.server.workspaces().some((w) => w.id === row.workspace_id)
  }

  share(input: { folderId: string; workspaceId: string; visibility: TeamFolder['visibility']; people: FolderPerson[] }): Promise<SharedFolder> {
    return this.serial(async () => {
      const scope = this.scope()
      if (!scope) throw new AppError('server_sign_in', 'Sign in to the server first.')
      const local = this.notes.folders().find((f) => f.id === input.folderId)
      if (!local) throw new AppError('folder_not_found', 'This folder no longer exists.')
      const existing = this.folderRows(scope).find((r) => r.folder_id === local.id)
      if (existing?.stopping) await this.finishStop(scope, existing.remote_id)
      if (this.folderRows(scope).some((r) => r.folder_id === local.id)) throw new AppError('folder_already_shared', 'This folder is already shared.')
      // the id is made here: however many times the request is sent, there is one folder
      const id = randomUUID()
      const want = { name: local.name.slice(0, 120), visibility: input.visibility, people: input.people }
      const wish = this.ctx.db.tx(() => {
        const draft = this.save(scope, { ...want, id, workspaceId: input.workspaceId, role: 'owner', owner: this.server.user()!.name, rev: 0 }, local.id, false)
        this.set(scope, id, { unmade: 1 })
        return this.want(scope, draft, want)
      })
      const made = await this.send(scope, wish)
      if (made) await this.folder(scope, made)
      return this.view(this.row(scope, id)!)
    })
  }

  update(input: { id: string; visibility: TeamFolder['visibility']; people: FolderPerson[] }): Promise<SharedFolder> {
    const { scope, row } = this.find(input.id)
    if (row.stopping) return Promise.reject(new AppError('server_folder_stopped', 'This folder is no longer being shared.'))
    // written at once, not when its turn comes: a pass under way must see it
    this.want(scope, row, { name: fromJson<Wanted | null>(row.wanted, null)?.name ?? row.name, visibility: input.visibility, people: input.people })
    return this.serial(async () => {
      const current = this.find(input.id).row
      if (!current.stopping) await this.send(scope, current)
      return this.view(this.find(input.id).row)
    })
  }

  /** Kept until the server confirms it, also for a folder of an account that is not signed in now. */
  async stop(id: string): Promise<void> {
    const now = this.scope(), row = (now && this.row(now, id)) ?? this.ctx.db.get<FolderRow>("SELECT * FROM team_folders WHERE remote_id = :id AND role = 'owner'", { id })
    if (!row) throw new AppError('server_not_found', 'This shared folder is gone.')
    const scope = { server: row.server, userId: row.user_id }
    this.set(scope, id, { stopping: 1 })
    if (now?.server === scope.server && now.userId === scope.userId) await this.serial(() => this.finishStop(scope, id))
  }

  /** Folders asked to stop that the server has not confirmed, after one more try. For whoever is about to delete what is written here. */
  async stillStopping(): Promise<{ title: string; url: string; account: string; server: string }[]> {
    const scope = this.scope()
    if (scope) await this.serial(async () => {
      for (const row of this.folderRows(scope)) if (row.stopping) try { await this.finishStop(scope, row.remote_id) } catch { /* listed below */ }
    })
    return this.ctx.db.all<FolderRow>('SELECT * FROM team_folders WHERE stopping = 1 ORDER BY name')
      .map((r) => ({ title: r.name, url: r.unmade ? '' : `${r.server}/folders/${r.remote_id}`, account: r.owner, server: r.server }))
  }

  leave(id: string): Promise<void> {
    return this.serial(async () => {
      const { scope, row } = this.find(id)
      // not found: an earlier try already took me out
      try { await this.ask(scope, 'DELETE', `${path(id)}/membership`) } catch (e) { if (code(e) !== 'server_not_found') throw e }
      this.drop(scope, row)
    })
  }

  /** Brings every shared folder up to date. Throws when the server cannot be reached. */
  run(): Promise<void> {
    return this.serial(async () => {
      const scope = this.scope()
      if (!scope) return
      this.refused = null
      // what was stopped is finished first
      for (const row of this.folderRows(scope)) {
        if (row.stopping) try { await this.finishStop(scope, row.remote_id) } catch (e) { this.refuse(e) }
      }
      const remote = await this.ask(scope, 'GET', '/api/v1/folders', undefined, shapes.folders)
      for (const row of this.folderRows(scope)) {
        if (row.stopping || remote.some((f) => f.id === row.remote_id)) continue
        if (!row.unmade) this.drop(scope, row)
        // the folder was deleted here before the server ever had it: that cancels the sharing
        else if (!this.notes.folders().some((f) => f.id === row.folder_id)) this.set(scope, row.remote_id, { stopping: 1 })
        else try { const made = await this.send(scope, row); if (made) remote.push(made) } catch (e) { this.refuse(e) }
      }
      for (let f of remote) {
        const row = this.row(scope, f.id)
        if (row?.stopping) continue
        try {
          if (row?.wanted && fromJson<Wanted>(row.wanted, { ...f, rev: 0 }).rev > f.rev) {
            const sent = await this.send(scope, row)
            // nothing more goes into a folder while who can read it is not confirmed
            if (!sent) continue
            f = sent
          }
          await this.folder(scope, f)
        } catch (e) { this.refuse(e) }
      }
      // everything else is up to date, but the person should know that something was not sent
      if (this.refused) throw new AppError(this.refused, 'Something in the shared folders was not sent.')
    })
  }

  /** One note or folder the server turns down does not stop the others. */
  private refuse(e: unknown): void {
    if (GIVE_UP.has(code(e))) throw e
    this.refused = code(e)
    this.ctx.log.warn('not synced', { code: this.refused })
  }

  /** The local folder for a shared one, made or renamed as needed. */
  private async mirror(scope: Scope, f: TeamFolder): Promise<FolderRow> {
    const row = this.row(scope, f.id)
    const local = row && this.notes.folders().find((x) => x.id === row.folder_id)
    if (!local) {
      const inside = this.noteRows(scope, f.id).filter((m) => !m.dismissed && this.live(m.note_id)).map((m) => m.note_id)
      // a restored library holds the folder under the id it had where the backup was made
      const used = new Set(this.folderRows(scope).map((r) => r.folder_id)), holding = new Set(inside.flatMap((id) => this.live(id)!.folderIds))
      const kept = this.notes.folders().find((x) => x.name === f.name && holding.has(x.id) && !used.has(x.id))
      const target = kept ?? this.notes.saveFolder({ name: f.name })
      // the local folder was deleted: that does not take anything out of the shared one
      if (inside.length) this.notes.addToFolder(inside, target.id)
      const saved = this.save(scope, f, target.id, !kept)
      if (kept) this.set(scope, f.id, { held: JSON.stringify(this.inside(kept.id)) })
      return kept ? this.row(scope, f.id)! : saved
    }
    if (local.name !== row.name && f.name === row.name && f.role === 'owner' && !row.wanted) {
      // I renamed it here
      const renamed = this.want(scope, row, { name: local.name.slice(0, 120), visibility: f.visibility, people: f.people })
      await this.send(scope, renamed)
      return this.row(scope, f.id)!
    }
    if (f.name !== row.name && !row.wanted) this.notes.saveFolder({ id: local.id, name: f.name })
    return this.save(scope, f, local.id, !!row.created)
  }

  private async folder(scope: Scope, f: TeamFolder): Promise<void> {
    const row = await this.mirror(scope, f)
    const states = new Map((await this.ask(scope, 'GET', `${path(f.id)}/notes`, undefined, shapes.noteStates)).map((s) => [s.id, s]))
    const mapped = this.noteRows(scope, f.id)
    for (const m of mapped) await this.each(f, row, m, states.get(m.remote_note))
    const known = new Set(mapped.map((m) => m.remote_note))
    for (const s of states.values()) if (!known.has(s.id) && !s.deleted) await this.receive(scope, f, row, s.id)
    if (f.role === 'viewer') return
    const taken = new Set([...this.noteRows(scope, f.id).map((m) => m.note_id), ...this.held(this.row(scope, f.id)!)])
    for (const n of this.notes.list({ folderId: row.folder_id, limit: 5000 })) {
      // only what is directly in the folder, not in folders inside it
      if (!n.folderIds.includes(row.folder_id) || taken.has(n.id) || BUSY.has(n.status) || (this.fresh.get(n.id) ?? 0) > Date.now()) continue
      // asked now, not when the list was read: the person may have taken it out since
      if (this.live(n.id)?.folderIds.includes(row.folder_id)) await this.publish(scope, f.id, n.id)
    }
  }

  /** The note, unless it is gone or in the trash. */
  private live(noteId: string): NoteDetail | null {
    if (!this.notes.exists(noteId)) return null
    const note = this.notes.get(noteId)
    return note.trashedAt ? null : note
  }

  private edited(m: NoteRow): boolean { return this.notes.exists(m.note_id) && fingerprint(this.notes.get(m.note_id)) !== m.hash }

  private destroy(noteId: string): void {
    if (!this.notes.exists(noteId)) return
    this.notes.trash([noteId])
    this.notes.destroy([noteId])
  }

  private forgetNote(m: NoteRow): void {
    this.ctx.db.run('DELETE FROM team_notes WHERE server = :server AND user_id = :user_id AND remote_id = :remote_id AND remote_note = :remote_note',
      { server: m.server, user_id: m.user_id, remote_id: m.remote_id, remote_note: m.remote_note })
  }
  private mark(m: NoteRow, set: { version?: number; hash?: string; dismissed?: number }): void {
    this.ctx.db.run(`UPDATE team_notes SET version = :version, hash = :hash, dismissed = :dismissed
      WHERE server = :server AND user_id = :user_id AND remote_id = :remote_id AND remote_note = :remote_note`, {
      version: set.version ?? m.version, hash: set.hash ?? m.hash, dismissed: set.dismissed ?? m.dismissed,
      server: m.server, user_id: m.user_id, remote_id: m.remote_id, remote_note: m.remote_note,
    })
  }
  private map(scope: Scope, remoteId: string, remoteNote: string, noteId: string, version: number, received: boolean, hash = fingerprint(this.notes.get(noteId))): void {
    this.ctx.db.run(`INSERT OR REPLACE INTO team_notes (server, user_id, remote_id, remote_note, note_id, version, hash, received, dismissed)
      VALUES (:server, :userId, :remoteId, :remoteNote, :noteId, :version, :hash, :received, 0)`,
    { ...scope, remoteId, remoteNote, noteId, version, received, hash })
  }

  private async each(f: TeamFolder, row: FolderRow, m: NoteRow, s: FolderNoteState | undefined): Promise<void> {
    const scope = { server: m.server, userId: m.user_id }
    // asked now, not when the pass began: the person may have released it since
    const held = (): boolean => this.held(this.row(scope, f.id) ?? row).includes(m.note_id)
    const note = this.live(m.note_id)
    const here = !!note && note.folderIds.includes(row.folder_id)
    if (!s && m.version === 0) {
      if (f.role === 'viewer') return
      // sent and not there: the same id again, so that there is never a second copy
      if (here && held()) return
      if (here) { if (!BUSY.has(note.status)) await this.push(f.id, m, note, fingerprint(note)); return }
      // taken out before it arrived: the server is told, so that it cannot appear afterwards
      await this.ask(scope, 'DELETE', `${path(f.id, m.remote_note)}?base=0`)
      return this.forgetNote(m)
    }
    // the server does not know it (restored from a backup, say): keep the note, and publish it again below
    if (!s) return this.forgetNote(m)
    // closed by my own removal before it ever arrived, and put back since: it goes again, as a new one
    if (m.version === 0 && s.deleted && s.version === 1) return this.forgetNote(m)
    // sent, and the answer was lost: it did arrive, and nobody has touched it since
    if (m.version === 0 && s.version === 1) this.mark(m, { version: (m.version = 1) })
    if (s.deleted) {
      // taken out of the folder by someone: a copy I only received goes, anything I wrote stays
      // 2: I took it out myself and the answer was lost, so it stays in my library
      if (m.received && m.dismissed !== 2 && !this.edited(m)) this.destroy(m.note_id)
      else if (here) this.notes.removeFromFolder([m.note_id], row.folder_id)
      return this.forgetNote(m)
    }
    if (!here) {
      if (m.dismissed === 1) return
      // someone worked on it after I took it out: their work wins and it comes back
      if (s.version > m.version) { this.forgetNote(m); return this.receive(scope, f, row, s.id) }
      // its author and the folder's owner take it out for everyone; anyone else only hides it from themselves
      if (f.role === 'owner' || (f.role === 'editor' && s.mine)) {
        this.mark(m, { dismissed: 2 })
        await this.ask(scope, 'DELETE', `${path(f.id, s.id)}?base=${m.version}`)
        return this.forgetNote(m)
      }
      return this.mark(m, { dismissed: 1 })
    }
    if (m.dismissed) this.mark(m, { dismissed: (m.dismissed = 0) })
    if (BUSY.has(note.status)) return
    const mine = fingerprint(note)
    const changedHere = mine !== m.hash
    if (s.version === m.version) {
      if (changedHere && f.role !== 'viewer' && !held()) await this.push(f.id, m, note, mine)
      return
    }
    const theirs = await this.ask(scope, 'GET', path(f.id, s.id), undefined, shapes.note)
    // read again: the note may have been typed in while the answer was on its way
    const now = this.live(m.note_id)
    if (!now) return
    const current = fingerprint(now)
    if (current !== m.hash && !same(outgoing(now), words(theirs))) this.keepBoth(now, f.role === 'viewer' || held() ? null : row.folder_id)
    this.apply(m.note_id, theirs)
    this.mark(m, { version: theirs.version, hash: fingerprint(this.notes.get(m.note_id)) })
  }

  private content(note: NoteDetail) {
    return {
      ...outgoing(note),
      meetingAt: note.startedAt ?? note.createdAt, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
  }

  private async push(remoteId: string, m: NoteRow, note: NoteDetail, hash: string): Promise<void> {
    try {
      const s = await this.ask({ server: m.server, userId: m.user_id }, 'PUT', path(remoteId, m.remote_note), { base: m.version, ...this.content(note) }, shapes.noteState)
      this.mark(m, { version: s.version, hash })
    } catch (e) {
      // someone got there first: the next pass sees their version and keeps both
      if (code(e) !== 'server_conflict') this.refuse(e)
    }
  }

  private async publish(scope: Scope, remoteId: string, noteId: string): Promise<void> {
    const note = this.notes.get(noteId)
    const remoteNote = randomUUID()
    // written down before it is sent: whatever happens to the answer, this note has this id on the server
    this.map(scope, remoteId, remoteNote, noteId, 0, false, fingerprint(note))
    const m = this.noteRows(scope, remoteId).find((r) => r.remote_note === remoteNote)!
    await this.push(remoteId, m, note, fingerprint(note))
  }

  private async receive(scope: Scope, f: TeamFolder, row: FolderRow, remoteNote: string): Promise<void> {
    const theirs = await this.ask(scope, 'GET', path(f.id, remoteNote), undefined, shapes.note)
    const made = this.notes.create({
      source: 'manual', folderId: row.folder_id, meta: { shared: true },
      ...(theirs.title ? { title: theirs.title } : {}), ...(theirs.meetingAt ? { createdAt: theirs.meetingAt } : {}),
    })
    this.apply(made.id, theirs)
    this.map(scope, f.id, remoteNote, made.id, theirs.version, !theirs.mine)
  }

  /** Takes the server's version. A part nobody else changed keeps the one here, with its links to the transcript. */
  private apply(noteId: string, theirs: FolderNote): void {
    const mine = outgoing(this.notes.get(noteId))
    const own = this.notes.get(noteId)
    this.notes.update(noteId, {
      title: theirs.title, titleSource: theirs.title ? 'user' : 'none',
      // a part that was taken out there, such as a withdrawn AI summary, is taken out here too
      ...(same(theirs.userDoc, mine.userDoc) ? {} : { userDoc: theirs.userDoc && withNames(cleanDoc(theirs.userDoc), own.userDoc) }),
      ...(same(theirs.aiDoc, mine.aiDoc) ? {} : { aiDoc: theirs.aiDoc && withNames(cleanDoc(theirs.aiDoc), own.aiDoc) }),
    })
  }

  /** Two people changed the same note: what was typed here is kept beside what came from the server. */
  private keepBoth(note: NoteDetail, folderId: string | null): void {
    const words = this.untitled()
    const copy = this.notes.create({ source: 'manual', title: `${note.title || words.note} (${words.mine})`, createdAt: note.createdAt, ...(folderId ? { folderId } : {}) })
    this.notes.update(copy.id, { ...(note.userDoc ? { userDoc: note.userDoc } : {}), ...(note.aiDoc ? { aiDoc: note.aiDoc } : {}) })
  }

  private forgetFolder(scope: Scope, row: FolderRow): void {
    this.ctx.db.run('DELETE FROM team_notes WHERE server = :server AND user_id = :userId AND remote_id = :remoteId', { ...scope, remoteId: row.remote_id })
    this.ctx.db.run('DELETE FROM team_folders WHERE server = :server AND user_id = :userId AND remote_id = :remoteId', { ...scope, remoteId: row.remote_id })
  }

  /** Access ended: the copies received go. Anything I wrote, or changed and had not sent, stays as my own. */
  private drop(scope: Scope, row: FolderRow): void {
    const rows = this.noteRows(scope, row.remote_id)
    this.forgetFolder(scope, row)
    for (const m of rows) {
      const elsewhere = this.ctx.db.get('SELECT 1 FROM team_notes WHERE note_id = :noteId', { noteId: m.note_id })
      if (m.received && !elsewhere && !this.edited(m)) this.destroy(m.note_id)
    }
    if (row.created && !this.notes.list({ folderId: row.folder_id, limit: 1 }).length) this.notes.deleteFolder(row.folder_id)
  }
}

const words = ({ title, userDoc, aiDoc }: FolderNote) => ({ title, userDoc, aiDoc })
/** Whichever lets more people in, person by person. */
function moreOpen(a: Who, b: Who): Who {
  const open = a.visibility === 'workspace' || b.visibility === 'workspace'
  const rank = { none: 0, viewer: 1, editor: 2 } as const
  /** someone not listed edits a folder open to the workspace, and has no part in any other */
  const role = (who: Who, email: string): FolderPerson['role'] | 'none' => who.people.find((p) => p.email === email)?.role ?? (who.visibility === 'workspace' ? 'editor' : 'none')
  const people: FolderPerson[] = []
  for (const email of new Set([...a.people, ...b.people].map((p) => p.email))) {
    const [x, y] = [role(a, email), role(b, email)]
    const most = rank[x] >= rank[y] ? x : y
    if (most !== 'none' && !(open && most === 'editor')) people.push({ email, role: most })
  }
  return { visibility: open ? 'workspace' : 'members', people }
}
