import { shareContract } from '@shared/contracts/share'
import { defineModule, type Ctx } from '../../core/module'
import { ServerConnection } from './connection'
import { ShareLinks } from './links'
import { ShareQuestions } from './questions'
import * as shapes from './shapes'

declare module '../../core/module' { interface Services { server: ServerConnection; shareLinks: ShareLinks } }

/** After the last keystroke, how long before the shared copy is updated. */
const QUIET_MS = 3000
const ends: (() => void)[] = []

export default defineModule({
  id: 'share',
  migrations: [{
    id: 'share/001-server',
    sql: `
CREATE TABLE share_account (id INTEGER PRIMARY KEY CHECK (id = 1), url TEXT NOT NULL, email_enabled INTEGER NOT NULL DEFAULT 0, user TEXT, workspaces TEXT NOT NULL DEFAULT '[]');
-- no reference to notes: a note's row must outlive it until the server has revoked the link.
-- A row is written before the first upload, with no share_id until the server has answered.
CREATE TABLE share_links (
  note_id TEXT NOT NULL, server TEXT NOT NULL, user_id TEXT NOT NULL, share_id TEXT NOT NULL, workspace_id TEXT NOT NULL, url TEXT NOT NULL,
  visibility TEXT NOT NULL, transcript INTEGER NOT NULL, source TEXT NOT NULL CHECK (source IN ('ai','mine')), expires_at INTEGER, people TEXT NOT NULL DEFAULT '[]',
  hash TEXT NOT NULL, revoke INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, server, user_id, workspace_id));
`,
  }, {
    // the links of the table before are asked from the server on the next connection
    id: 'share/002-links',
    sql: `
ALTER TABLE share_account ADD COLUMN version TEXT NOT NULL DEFAULT '';
DROP TABLE share_links;
-- no reference to notes: a note's row must outlive it until the server has revoked the link.
-- One row per link, written before the first request. See links.ts for what the columns mean.
CREATE TABLE share_links (
  server TEXT NOT NULL, user_id TEXT NOT NULL, share_id TEXT NOT NULL, note_id TEXT NOT NULL, account TEXT NOT NULL, workspace_id TEXT NOT NULL,
  url TEXT NOT NULL, title TEXT NOT NULL,
  visibility TEXT NOT NULL, transcript INTEGER NOT NULL, source TEXT, expires_at INTEGER, people TEXT NOT NULL,
  revoke INTEGER NOT NULL, pending INTEGER NOT NULL, wish INTEGER NOT NULL, loose INTEGER NOT NULL,
  known TEXT NOT NULL, reach TEXT NOT NULL, base INTEGER NOT NULL, revision INTEGER NOT NULL, mark TEXT NOT NULL,
  hash TEXT NOT NULL, sent_hash TEXT NOT NULL, found INTEGER NOT NULL, elsewhere INTEGER NOT NULL,
  PRIMARY KEY (server, user_id, share_id));
CREATE INDEX share_links_by_note ON share_links(note_id);
`,
  }, { id: 'share/003-older', sql: 'ALTER TABLE share_links ADD COLUMN older INTEGER NOT NULL DEFAULT 0;' }, {
    id: 'share/004-given',
    sql: `
ALTER TABLE share_links ADD COLUMN given INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN carried INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN outs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE share_links ADD COLUMN agreed TEXT NOT NULL DEFAULT '';
ALTER TABLE share_links ADD COLUMN off INTEGER NOT NULL DEFAULT 0;
UPDATE share_links SET older = 7 WHERE older = 1 OR elsewhere = 1;
`,
  }, {
    id: 'share/005-program',
    sql: `
ALTER TABLE share_links ADD COLUMN program INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN kept TEXT NOT NULL DEFAULT '';
ALTER TABLE share_links ADD COLUMN waited INTEGER NOT NULL DEFAULT 0;
`,
  }, {
    id: 'share/006-stopped',
    sql: `
ALTER TABLE share_links ADD COLUMN cleaned INTEGER NOT NULL DEFAULT 0;
-- links that ended, kept so that a server put back to an earlier copy does not bring one back; again: it did, and the link was ended once more
CREATE TABLE share_stopped (
  server TEXT NOT NULL, user_id TEXT NOT NULL, share_id TEXT NOT NULL, note_id TEXT NOT NULL, again INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (server, user_id, share_id));
CREATE INDEX share_stopped_by_note ON share_stopped(note_id);
`,
  }],
  setup(ctx: Ctx) {
    const server = new ServerConnection(ctx)
    const shares = new ShareLinks(ctx, server, (noteId) => ctx.broadcast(shareContract, 'shareChanged', { noteId }), (code) => ctx.broadcast(shareContract, 'refused', { code }))
    ctx.provide('server', server)
    ctx.provide('shareLinks', shares)
    const questions = new ShareQuestions(server, shares)
    const timers = new Map<string, NodeJS.Timeout>()
    const soon = (noteId: string): void => {
      clearTimeout(timers.get(noteId))
      timers.set(noteId, setTimeout(() => { timers.delete(noteId); void shares.update(noteId) }, QUIET_MS))
    }
    ends.push(() => { shares.stop(); for (const t of timers.values()) clearTimeout(t) })
    server.onChange(() => ctx.broadcast(shareContract, 'changed', null))

    // the shared copy follows the note; a trashed or deleted note stops being shared
    ctx.bus.on('note.updated', ({ id, fields }) => {
      if (!fields.some((f) => ['title', 'userDoc', 'aiDoc', 'transcript'].includes(f))) return
      soon(id)
    })
    ctx.bus.on('note.mentions', ({ id }) => soon(id))
    ctx.bus.on('note.edited', ({ id, fields }) => { shares.edited(id, fields); soon(id) })
    ctx.bus.on('note.redacted', ({ id, fields, undone }) => shares.redacted(id, fields, undone))
    ctx.bus.on('note.byProgram', ({ id, fields, before }) => { shares.hold(id, fields, before); soon(id) })
    ctx.bus.on('recording.stopped', ({ noteId }) => soon(noteId))
    const ended = async ({ id }: { id: string }): Promise<void> => {
      const left = await shares.remove(id)
      // the note is gone from sight, so say that its link is not
      if (left?.pendingRemoval) ctx.broadcast(shareContract, 'removalWaiting', { signedOut: left.signedOut })
    }
    ctx.bus.on('note.trashed', ended)
    ctx.bus.on('note.deleted', ended)
    // The notes are others now. Restoring marked their links, so that no old text goes out by itself; one whose note is gone is stopped.
    ctx.bus.on('library.restored', () => { ctx.broadcast(shareContract, 'changed', null); void shares.flush() })

    ctx.handle(shareContract, {
      status: () => server.status(),
      connect: ({ url }) => server.connect(url),
      disconnect: () => server.disconnect(),
      signIn: async ({ email, password }) => { const s = await server.signIn(email, password); void shares.flush(); return s },
      magicLink: ({ email }) => server.magicLink(email),
      useLink: async (input) => { const s = await server.useLink(input); void shares.flush(); return s },
      signOut: () => server.signOut(),
      members: ({ workspaceId }) => server.request('GET', `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`, undefined, shapes.members),
      get: ({ noteId }) => shares.get(noteId),
      save: (input) => shares.save(input),
      remove: ({ noteId }) => shares.remove(noteId),
      endedAgain: ({ noteId }) => shares.endedAgain(noteId),
      questions: (input) => questions.get(input),
      setQuestions: (input) => questions.set(input),
      guests: ({ noteId, workspaceId }) => shares.guests(noteId, workspaceId),
      resumeGuests: ({ noteId, workspaceId }) => shares.resumeGuests(noteId, workspaceId),
      waiting: () => shares.waiting(),
      loose: () => shares.loose(),
      stopLink: ({ id }) => shares.stopLink(id),
      sharedWithMe: () => server.request('GET', '/api/v1/shared-with-me', undefined, shapes.sharedItems),
      shared: ({ id }) => server.request('GET', `/api/v1/shares/${encodeURIComponent(id)}`, undefined, shapes.sharedNote),
    })
  },
  start(ctx) {
    // roles may have changed, and revocations or edits made offline are still waiting
    // an answer about the account that makes no sense must not hold back a removal
    const catchUp = () => void ctx.use('server').refresh().catch(() => undefined).then(() => ctx.use('shareLinks').flush()).catch(() => undefined)
    catchUp()
    const retry = setInterval(catchUp, 60_000)
    ends.push(() => clearInterval(retry))
  },
  stop() { for (const end of ends.splice(0)) end() },
})
