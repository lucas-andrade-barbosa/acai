import { z } from 'zod'
import { AppError } from '@shared/contract'
import { chatContract, readerContract } from '@shared/contracts/chat'
import { MOST_AFTER, recipesContract } from '@shared/contracts/recipes'
import { defineModule } from '../../core/module'
import { appLanguage } from '../../language'
import { onUnlock } from '../../lock'
import { AfterMeeting } from './after'
import { CHANGES_MIGRATION, type Proposal } from './changes'
import { Chats } from './chats'
import { Engine } from './engine'
import type { DocumentReader } from './reader'
import { Recipes } from './recipes'

let chats: Chats | undefined
let recipes: Recipes | undefined
let after: AfterMeeting | undefined
let reader: Promise<DocumentReader> | undefined

export default defineModule({
  id: 'chat',
  migrations: [{
    id: 'chat/001-files',
    sql: `CREATE TABLE chat_files (id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE, name TEXT NOT NULL, mime TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX chat_files_by_message ON chat_files(message_id);`,
  }, {
    id: 'chat/002-recipes',
    sql: `ALTER TABLE recipes ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
      ALTER TABLE recipes ADD COLUMN model TEXT NOT NULL DEFAULT '';
      ALTER TABLE recipes ADD COLUMN deleted_at INTEGER;
      CREATE TABLE recipe_runs (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, done INTEGER NOT NULL DEFAULT 0);`,
  }, CHANGES_MIGRATION, {
    id: 'chat/004-several-recipes',
    // the recipes that had their turn with this note, while others still wait
    sql: `ALTER TABLE recipe_runs ADD COLUMN ran TEXT NOT NULL DEFAULT '[]';`,
  }],
  settings: {
    /** the model chosen in a conversation, as in `ai.smart`, or an effort alone for the usual one; empty is the usual one as it is */
    'chat.model': z.string().max(300).default(''),
    /** the recipes that run by themselves when a meeting ends, in this order. Earlier versions kept the only one as text. */
    'recipes.after': z.preprocess((v) => (typeof v === 'string' ? [v].filter(Boolean) : v), z.array(z.string().max(80)).max(MOST_AFTER).default([])),
  },
  setup(ctx) {
    const c = chats = new Chats(ctx, new Engine(ctx), {
      threads: () => ctx.broadcast(chatContract, 'threadsChanged', null),
      message: (m) => ctx.broadcast(chatContract, 'message', m),
      answered: (id) => ctx.broadcast(chatContract, 'changeAnswered', { id }),
      removed: (threadId, ids) => ctx.broadcast(chatContract, 'removed', { threadId, ids }),
    })
    ctx.provide('ask', c)
    /** The person put this text in the note, or took it out again. */
    const edited = (change: Pick<Proposal, 'noteId' | 'field'> | null): void => { if (change) ctx.bus.emit('note.edited', { id: change.noteId, fields: [change.field] }) }
    ctx.handle(chatContract, {
      threads: (o) => c.threads(o),
      get: ({ id }) => c.get(id),
      rename: ({ id, title }) => c.rename(id, title),
      pin: ({ id, pinned }) => c.pin(id, pinned),
      remove: ({ id }) => c.remove(id),
      setScope: ({ id, scope }) => c.setScope(id, scope),
      send: (o) => c.send(o),
      stop: ({ id }) => c.stop(id),
      // loaded when first needed: it is the only part that needs Electron
      readFile: async (file) => (await (reader ??= import('./reader').then((m) => new m.DocumentReader()))).read(file),
      retry: ({ id, model }) => c.retry(id, model),
      answerAsk: ({ id, allow }) => c.answerAsk(id, allow),
      changes: ({ messageId }) => c.changes.of(messageId),
      acceptChange: ({ id, text }) => edited(c.changes.accept(id, text)),
      refuseChange: ({ id }) => c.changes.refuse(id),
      reopenChange: ({ id }) => edited(c.changes.reopen(id)),
      insert: ({ messageId, noteId }) => { c.insert(messageId, noteId); edited({ noteId, field: 'userDoc' }) },
      undoInsert: ({ messageId }) => edited({ noteId: c.undoInsert(messageId), field: 'userDoc' }),
      scopes: ({ query }) => c.scopes(query),
      reach: ({ scope }) => c.reach(scope),
      names: ({ scope, noteIds }) => c.names(scope, noteIds),
    })
    ctx.handle(readerContract, {
      // only the page that was opened for the document may have it
      file: async (_i, { senderId }) => { const r = await reader; if (!r?.owns(senderId)) throw new AppError('forbidden', 'not allowed'); return r.given() },
    })
    ctx.bus.on('note.deleted', ({ id }) => c.forget(id))
    ctx.bus.on('transcripts.expiring', ({ ids }) => c.expiring(ids))
    ctx.bus.on('note.updated', ({ fields }) => { if (fields.includes('transcript')) c.linesChanged() })

    const r = recipes = new Recipes(ctx.db, () => { after?.tidy(); ctx.broadcast(recipesContract, 'changed', null) })
    const a = after = new AfterMeeting(ctx, r, c, (told) => ctx.broadcast(recipesContract, 'ran', told))
    ctx.provide('recipeTexts', r.handed((id) => ctx.settings.get<string[]>('recipes.after').includes(id)))
    ctx.handle(recipesContract, {
      list: () => ({ recipes: r.list(), missing: r.missing() }),
      save: (i) => r.save(i),
      remove: ({ id }) => r.remove(id),
      restore: ({ id }) => r.restore(id),
      reset: ({ id }) => r.reset(id, appLanguage(ctx.settings)),
      bringBack: () => r.bringBack(),
      export: ({ ids }) => r.export(ids),
      read: ({ text }) => r.read(text),
      add: ({ recipes }) => r.add(recipes),
    })
    ctx.bus.on('recording.stopped', ({ noteId }) => a.ended(noteId))
    ctx.bus.on('recording.settled', ({ noteId, reason }) => a.settled(noteId, reason))
    onUnlock(ctx, () => a.resume())
    ctx.bus.on('recording.started', ({ noteId }) => a.again(noteId))
    ctx.bus.on('note.trashed', ({ id }) => a.stop(id))
    ctx.bus.on('setting.changed', ({ key }) => { if (key === 'app.language') r.seed(appLanguage(ctx.settings)) })
    ctx.bus.on('library.restored', () => {
      c.recover(); c.clean(); ctx.broadcast(chatContract, 'threadsChanged', null)
      r.purge(); r.seed(appLanguage(ctx.settings)); a.drop()
    })
  },
  async start(ctx) {
    chats?.recover(); chats?.clean(); recipes?.purge(); recipes?.seed(appLanguage(ctx.settings))
    // heard by the window, which knows what is on the screen
    try { ctx.use('shortcuts').add({ id: 'chat.toggle', label: 'chat.shortcut', keys: 'Ctrl+J', local: true, run: () => {} }) } catch (e) { ctx.log.warn('no shortcuts to add to', { code: (e as { code?: string }).code }) }
    // only once every module has started is it known whether words of a meeting are still to come
    await new Promise((done) => setImmediate(done))
    after?.resume()
  },
  busy: (ctx) => ((ctx.use('ask') as Chats).busy() ? 'chat_answering' : null),
  async stop() { (await reader)?.close(); reader = undefined; await after?.leave(); await chats?.leave() },
})
