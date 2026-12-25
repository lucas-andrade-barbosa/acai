import { notesContract, type DocField } from '@shared/contracts/notes'
import { docToMarkdown } from '@shared/doc'
import type { Doc } from '@shared/types'
import { defineModule } from '../../core/module'
import { appLanguage } from '../../language'
import { fingerprint } from '../../fingerprint'
import { OpenWindows, watchPage, type Unanswered } from './leaving'
import { mentioning, NotesService } from './service'
import { askUnanswered } from './unanswered'

/** Whether two documents say the same, apart from empty lines at the end. */
function sameWords(a: Doc | null, b: Doc): boolean {
  const said = (doc: Doc | null): string => {
    const content = doc?.content ?? []
    return fingerprint({ type: 'doc', content: content.slice(0, content.findLastIndex((n) => n.type !== 'paragraph' || !!n.content?.length) + 1) })
  }
  return said(a) === said(b)
}

declare module '../../core/module' { interface Services { notes: NotesService } }

let timer: NodeJS.Timeout | undefined
let windows = new OpenWindows()
let askToSave: () => void = () => {}
let question: (withdrawn: AbortSignal) => Promise<Unanswered> = async () => 'leave'

export default defineModule({
  id: 'notes',
  migrations: [
    { id: 'notes/001-favorites', sql: 'CREATE TABLE note_favorites (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, added_at INTEGER NOT NULL);' },
    // finding the sample must not read the whole library: chat asks on every message
    { id: 'notes/002-sample-index', sql: "CREATE INDEX notes_samples ON notes(id) WHERE source = 'demo'" },
    // what a question reaches is counted again on every change, also during a recording: without reading the notes themselves
    { id: 'notes/003-by-meeting', sql: 'CREATE INDEX notes_by_meeting ON notes(trashed_at, COALESCE(started_at, created_at) DESC, id DESC)' },
    // what the person's own notes were before a change they accepted; removed text is rewritten out of the file (see privacy/scrub.ts)
    { id: 'notes/004-own-versions', sql: `CREATE TABLE own_versions (id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, doc TEXT NOT NULL, created_at INTEGER NOT NULL,
      from_chat INTEGER NOT NULL DEFAULT 0, put TEXT NOT NULL DEFAULT '');
      CREATE INDEX own_versions_by_note ON own_versions(note_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS privacy_scrub (id INTEGER PRIMARY KEY CHECK (id = 1));
      CREATE TRIGGER privacy_scrub_own_versions AFTER DELETE ON own_versions BEGIN
        INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub); END;` },
    { id: 'notes/005-mentioning', sql: [mentioning('notes', 'user_doc'), mentioning('notes', 'ai_doc'), mentioning('own_versions', 'doc'), mentioning('note_versions', 'doc')].join('\n') },
  ],
  setup(ctx) {
    windows = new OpenWindows()
    const watched = new Set<number>()
    askToSave = () => ctx.broadcast(notesContract, 'flush', null)
    question = (withdrawn) => {
      ctx.log.warn('a window with unsaved text does not answer')
      return askUnanswered(appLanguage(ctx.settings), withdrawn)
    }
    ctx.bus.on('app.sessionEnd', ({ stage }) => {
      if (stage === 'asked') ctx.broadcast(notesContract, 'save', null)
      else windows.rush()
    })
    ctx.bus.on('app.windowHiding', () => ctx.broadcast(notesContract, 'save', null))
    const notes = new NotesService(ctx.db, ctx.bus, {
      notes: (ids) => ctx.broadcast(notesContract, 'changed', { ids }),
      doc: (id, field, origin) => ctx.broadcast(notesContract, 'docChanged', { id, field, origin }),
      folders: () => ctx.broadcast(notesContract, 'foldersChanged', null),
      favorites: () => ctx.broadcast(notesContract, 'favoritesChanged', null),
      tags: () => ctx.broadcast(notesContract, 'tagsChanged', null),
    })
    ctx.provide('notes', notes)
    ctx.bus.on('library.restored', () => notes.restored())
    /** Stores what an editor sends. It also saves what it adds on its own when it opens, which is not the person changing anything. */
    const typed = (field: DocField, { id, doc, origin, seen }: { id: string; doc: Doc; origin?: string | undefined; seen?: number | undefined }): number => {
      const before = notes.exists(id) ? notes.get(id)[field] : null
      const rev = notes.store(id, field, doc, origin, seen)
      if (!sameWords(before, doc)) ctx.bus.emit('note.edited', { id, fields: [field] })
      return rev
    }
    ctx.handle(notesContract, {
      list: (f) => notes.list(f),
      summaries: ({ ids }) => notes.summary(ids),
      get: ({ id }) => ({ ...notes.get(id), revs: notes.revisions(id) }),
      create: (i) => notes.create(i),
      setTitle: ({ id, title, seen }) => {
        notes.sinceRestore(seen)
        const before = notes.get(id).title
        notes.update(id, { title, titleSource: title ? 'user' : 'none' })
        if (title !== before) ctx.bus.emit('note.edited', { id, fields: ['title'] })
      },
      recover: (i) => ({ id: notes.recover(i) }),
      setUserDoc: (i) => typed('userDoc', i),
      setAiDoc: (i) => typed('aiDoc', i),
      ownVersions: ({ id }) => notes.ownVersions(id).map((v) => ({ id: v.id, createdAt: v.createdAt, markdown: docToMarkdown(v.doc) })),
      restoreOwn: ({ id, versionId }) => { notes.restoreOwn(id, versionId); ctx.bus.emit('note.edited', { id, fields: ['userDoc'] }) },
      window: async ({ open }, { senderId }) => {
        if (!open) { windows.left(senderId); return }
        windows.add(senderId)
        if (watched.has(senderId)) return
        watched.add(senderId)
        const page = (await import('electron')).webContents?.fromId(senderId)
        if (page) watchPage(page, () => windows.left(senderId))
      },
      pending: ({ unsaved }, { senderId }) => windows.pending(senderId, unsaved),
      flushed: async ({ waiting }, { senderId }) => {
        if (!waiting) { windows.left(senderId); return }
        windows.asking(senderId)
        // the question may be in a window hidden in the tray
        const { showMainWindow } = await import('../../core/window')
        showMainWindow()
      },
      trash: ({ ids }) => notes.trash(ids),
      restore: ({ ids }) => notes.restore(ids),
      destroy: ({ ids }) => notes.destroy(ids),
      emptyTrash: () => notes.emptyOldTrash(-1),
      favorites: () => notes.favorites(),
      setFavorite: ({ ids, on }) => notes.setFavorite(ids, on),
      setPeople: ({ id, people }) => notes.setPeople(id, people),
      folders: () => notes.folders(),
      saveFolder: (i) => notes.saveFolder(i),
      deleteFolder: ({ id }) => notes.deleteFolder(id),
      addToFolder: ({ ids, folderId }) => ({ added: notes.addToFolder(ids, folderId) }),
      removeFromFolder: ({ ids, folderId }) => ({ removed: notes.removeFromFolder(ids, folderId) }),
      tags: () => notes.tags(),
      saveTag: (i) => notes.saveTag(i),
      deleteTag: ({ id }) => notes.deleteTag(id),
      tagNotes: ({ ids, tagId, on }) => notes.tagNotes(ids, tagId, on),
      setTags: ({ id, tagIds }) => notes.setTags(id, tagIds),
    })
  },
  start(ctx) {
    const sweep = () => { if (!ctx.db.writable) return; const n = ctx.use('notes').emptyOldTrash(); if (n) ctx.log.info('old trash removed', { count: n }) }
    sweep()
    timer = setInterval(sweep, 6 * 3_600_000)
  },
  /** The database closes after every module has stopped, so this is the last chance to receive what is being typed. */
  async stop() {
    clearInterval(timer)
    await windows.settle(askToSave, question)
  },
})
