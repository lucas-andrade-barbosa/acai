import { AppError } from '@shared/contract'
import { FILING_GRACE } from '@shared/contracts/calendar'
import { sharedFoldersContract, type Discussion, type Subject } from '@shared/contracts/shared-folders'
import { defineModule, type Ctx } from '../../core/module'
import * as shapes from './shapes'
import { FolderSync } from './sync'

declare module '../../core/module' { interface Services { sharedFolders: Pick<FolderSync, 'stillStopping' | 'unfiled'> } }

const QUIET_MS = 3000
/** how often others' changes are asked for */
const EVERY_MS = 30_000
/** kept per database: tests run two profiles side by side in one process */
const begins = new WeakMap<Ctx['db'], () => void>()
const stops = new WeakMap<Ctx['db'], () => void>()
let running: Ctx['db'][] = []

/** `systemLocale` is the one the interface follows; it is passed in so that tests run without Electron. */
export const sharedFoldersModule = (systemLocale: () => string) => defineModule({
  id: 'sharedFolders',
  migrations: [{
    id: 'team/001-folders',
    sql: `
-- which local folder mirrors which shared one, per server and person
CREATE TABLE team_folders (
  server TEXT NOT NULL, user_id TEXT NOT NULL, remote_id TEXT NOT NULL, folder_id TEXT NOT NULL, workspace_id TEXT NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL, visibility TEXT NOT NULL, owner TEXT NOT NULL, people TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL DEFAULT 0,
  -- what the owner asked for and the server has not confirmed, written before it is sent
  rev INTEGER NOT NULL DEFAULT 0, wanted TEXT, unmade INTEGER NOT NULL DEFAULT 0, stopping INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (server, user_id, remote_id));
-- the server version each note last matched, and a fingerprint of its words then
CREATE TABLE team_notes (
  server TEXT NOT NULL, user_id TEXT NOT NULL, remote_id TEXT NOT NULL, remote_note TEXT NOT NULL, note_id TEXT NOT NULL,
  version INTEGER NOT NULL, hash TEXT NOT NULL, received INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (server, user_id, remote_id, remote_note));
CREATE INDEX team_notes_by_note ON team_notes(note_id);
`,
  }, {
    // the most open of what was sent and never answered
    id: 'team/002-reach',
    sql: 'ALTER TABLE team_folders ADD COLUMN reach TEXT;',
  }, {
    // what a restored backup brought back, see `settleRestore`
    id: 'team/003-restored',
    sql: "ALTER TABLE team_folders ADD COLUMN restored INTEGER NOT NULL DEFAULT 0; ALTER TABLE team_folders ADD COLUMN held TEXT NOT NULL DEFAULT '[]';",
  }],
  setup(ctx: Ctx) {
    const sync = new FolderSync(ctx, () => {
      let language = 'system'
      try { language = ctx.settings.get<string>('app.language') } catch { /* settings of the app module */ }
      const pt = (language === 'system' ? systemLocale() : language).toLowerCase().startsWith('pt')
      return pt ? { note: 'Sem título', mine: 'minha versão' } : { note: 'Untitled', mine: 'my version' }
    })
    let lastSync: number | null = null
    let error: string | null = null
    let soonTimer: NodeJS.Timeout | undefined
    let poll: NodeJS.Timeout | undefined
    let held: NodeJS.Timeout | undefined
    let stopped = false

    const pass = async () => {
      if (stopped) return { lastSync, error }
      const before = JSON.stringify([sync.list(), error])
      try {
        await sync.run()
        lastSync = Date.now()
        error = null
      } catch (e) {
        if (stopped) return { lastSync, error }
        error = e instanceof AppError ? e.code : 'internal'
        if (!(e instanceof AppError)) ctx.log.error('sync failed', { error: e instanceof Error ? e.name : 'unknown' })
      }
      if (!stopped && JSON.stringify([sync.list(), error]) !== before) ctx.broadcast(sharedFoldersContract, 'changed', null)
      return { lastSync, error }
    }
    const soon = (ms = QUIET_MS) => { clearTimeout(soonTimer); soonTimer = setTimeout(() => void pass(), ms) }

    ctx.provide('sharedFolders', {
      stillStopping: () => sync.stillStopping(),
      unfiled: (noteId, folderIds) => {
        const sent = sync.unfiled(noteId, folderIds)
        // what was sent is taken out again now, not at the next round
        soon(0)
        return sent
      },
    })
    ctx.bus.on('note.seriesFiled', ({ id }) => {
      sync.hold(id, FILING_GRACE)
      clearTimeout(held)
      held = setTimeout(() => void pass(), FILING_GRACE + 100)
    })
    ctx.bus.on('note.updated', () => soon())
    // a person mentioned has another name: nobody edited the note, and the team reads that name too
    ctx.bus.on('note.mentions', () => soon())
    ctx.bus.on('note.edited', ({ id, fields }) => { if (fields.some((f) => f !== 'transcript')) sync.release(id) })
    ctx.bus.on('note.folderAdded', () => soon())
    ctx.bus.on('note.trashed', () => soon())
    ctx.bus.on('note.deleted', () => soon())
    ctx.bus.on('recording.stopped', () => soon())
    ctx.bus.on('library.restored', () => { sync.restored(); soon(200) })

    /** The server address of a note's comments, or null when nobody else can see the note. */
    const base = (to: Subject): string | null => {
      if ('shareId' in to) return `/api/v1/shares/${encodeURIComponent(to.shareId)}`
      const placed = sync.placement(to.noteId)
      if (placed) return `/api/v1/folders/${placed.remote_id}/notes/${placed.remote_note}`
      const share = ctx.use('shareLinks').remoteId(to.noteId)
      return share ? `/api/v1/shares/${encodeURIComponent(share)}` : null
    }
    const discussion = async (to: Subject): Promise<Discussion> => {
      const at = base(to)
      return at ? { shared: true, comments: await ctx.use('server').request('GET', `${at}/comments`, undefined, shapes.comments) } : { shared: false, comments: [] }
    }
    const required = (to: Subject): string => {
      const at = base(to)
      if (!at) throw new AppError('server_not_found', 'This note is not shared.')
      return at
    }

    const changed = () => ctx.broadcast(sharedFoldersContract, 'changed', null)
    ctx.handle(sharedFoldersContract, {
      folders: () => sync.list(),
      // a refusal or a lost answer changes what there is to show, too
      share: (input) => sync.share(input).finally(changed),
      update: (input) => sync.update(input).finally(changed),
      stop: ({ id }) => sync.stop(id).finally(changed),
      leave: ({ id }) => sync.leave(id).finally(changed),
      sendHeld: ({ id }) => { sync.release(null, id); return pass() },
      sync: () => pass(),

      comments: discussion,
      addComment: async ({ to, body, id }) => { await ctx.use('server').request('POST', `${required(to)}/comments`, { body, id }); return discussion(to) },
      resolveComment: async ({ to, id, resolved }) => { await ctx.use('server').request('PATCH', `/api/v1/comments/${encodeURIComponent(id)}`, { resolved }); return discussion(to) },
      deleteComment: async ({ to, id }) => {
        // already gone is what was asked for: the answer to the first try may have been lost
        await ctx.use('server').request('DELETE', `/api/v1/comments/${encodeURIComponent(id)}`).catch((e: unknown) => { if (!(e instanceof AppError) || e.code !== 'server_not_found') throw e })
        return discussion(to)
      },
      mentions: async () => {
        if (!ctx.use('server').user()) return []
        return (await ctx.use('server').request('GET', '/api/v1/mentions', undefined, shapes.mentions)).map((m) => {
          const folder = /\/folders\/([\w-]+)\/([\w-]+)$/.exec(m.url)
          return { ...m, noteId: folder ? sync.localNote(folder[1]!, folder[2]!) : ctx.use('shareLinks').noteFor(m.url) }
        })
      },
      readMentions: async () => { await ctx.use('server').request('POST', '/api/v1/mentions/read') },
    })

    // signing in, or the server coming back, is a reason to catch up
    begins.set(ctx.db, () => { sync.settleRestore(); ctx.use('server').onChange(() => soon(200)); soon(500); poll = setInterval(() => void pass(), EVERY_MS) })
    stops.set(ctx.db, () => { stopped = true; sync.close(); clearTimeout(soonTimer); clearTimeout(held); clearInterval(poll) })
    running.push(ctx.db)
  },
  start(ctx) { begins.get(ctx.db)?.() },
  stop() {
    for (const db of running) stops.get(db)?.()
    running = []
  },
})
