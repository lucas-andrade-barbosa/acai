import { z } from 'zod'
import { enhanceContract, templateRule, USUAL_TEMPLATE, type TemplateRule } from '@shared/contracts/enhance'
import { defineModule } from '../../core/module'
import { appLanguage } from '../../language'
import { onUnlock } from '../../lock'
import { usualTemplate } from './choice'
import { Rules } from './rules'
import { Templates } from './templates'
import { Writer } from './writer'

let writer: Writer | undefined
let templates: Templates | undefined

export default defineModule({
  id: 'enhance',
  migrations: [{
    id: 'enhance/001-state',
    sql: `CREATE TABLE enhance_state (
      note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, error TEXT, cut INTEGER NOT NULL DEFAULT 0, model TEXT,
      written TEXT NOT NULL DEFAULT '', until_ms INTEGER NOT NULL DEFAULT 0, last TEXT NOT NULL DEFAULT '', pending TEXT);
      CREATE TABLE enhance_versions (version_id TEXT PRIMARY KEY REFERENCES note_versions(id) ON DELETE CASCADE, written TEXT NOT NULL, until_ms INTEGER NOT NULL);`,
  }, {
    // `template_id` is a template, whose rows go when it is deleted, or USUAL_TEMPLATE
    id: 'enhance/002-folder-templates',
    sql: 'CREATE TABLE folder_templates (folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE, template_id TEXT NOT NULL);',
  }, {
    // 1 when people were named, or hidden lines brought back, after the notes were written
    id: 'enhance/003-retold',
    sql: `ALTER TABLE enhance_state ADD COLUMN retold INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE enhance_versions ADD COLUMN retold INTEGER NOT NULL DEFAULT 0;`,
  }, {
    // why the notes, and each version of them, have the template they have (see choice.ts); null when it is not known
    id: 'enhance/004-template-choice',
    sql: `ALTER TABLE enhance_state ADD COLUMN choice TEXT;
      ALTER TABLE enhance_versions ADD COLUMN choice TEXT;
      DELETE FROM folder_templates WHERE template_id <> 'usual' AND template_id NOT IN (SELECT id FROM templates);`,
  }, {
    id: 'enhance/005-template-style',
    sql: `ALTER TABLE templates ADD COLUMN style TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE templates ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;`,
  }, {
    // `from_chat` is 1 for a version that a change accepted in the chat had put there; `put` is the accepted text that came after a version
    id: 'enhance/006-from-chat',
    sql: `ALTER TABLE enhance_versions ADD COLUMN from_chat INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE enhance_versions ADD COLUMN put TEXT NOT NULL DEFAULT '';`,
  }, {
    // what the person asked for in the attempt that failed, for when they try again
    id: 'enhance/006-failed-instructions',
    sql: 'ALTER TABLE enhance_state ADD COLUMN instructions TEXT;',
  }, {
    // notes the person wants no suggested template for
    id: 'enhance/007-suggestion-dismissed',
    sql: 'CREATE TABLE enhance_dismissed (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE);',
  }],
  settings: {
    /** write the notes when a recording ends */
    'enhance.auto': z.boolean().default(true),
    'enhance.title': z.boolean().default(true),
    /** empty: the language of the meeting */
    'enhance.language': z.string().max(20).default(''),
    /** empty: the model chooses the sections */
    'enhance.template': z.string().max(80).default(''),
    /** templates by type of meeting, in the order they are looked at */
    'enhance.rules': z.array(templateRule).max(50).default([]),
  },
  setup(ctx) {
    const store = templates = new Templates(ctx.db, () => ctx.broadcast(enhanceContract, 'templatesChanged', null))
    const rules = new Rules(ctx.db, () => ctx.settings.get<TemplateRule[]>('enhance.rules'), (id) => !!store.get(id), () => { try { return ctx.use('calendar').ownAddresses?.() ?? new Set() } catch { return new Set() } })
    const w = writer = new Writer(ctx, store, rules, (noteId, state) => ctx.broadcast(enhanceContract, 'changed', { noteId, state }))
    ctx.provide('enhance', w)
    ctx.provide('templateTexts', store.handed((id) => ctx.settings.get('enhance.template') === id || ctx.settings.get<TemplateRule[]>('enhance.rules').some((r) => r.templateId === id)))
    ctx.handle(enhanceContract, {
      state: ({ noteId }) => w.state(noteId),
      run: ({ noteId, ...options }) => { w.begin(noteId, options) },
      stop: ({ noteId }) => w.stop(noteId),
      versions: ({ noteId }) => w.versions(noteId),
      choose: ({ noteId, templateId }) => w.pick(noteId, templateId),
      dismissSuggestion: ({ noteId }) => w.dismissSuggestion(noteId),
      restore: ({ noteId, versionId }) => { w.restore(noteId, versionId); ctx.bus.emit('note.edited', { id: noteId, fields: ['aiDoc'] }) },
      templates: () => store.list(),
      folderTemplates: () => store.byFolder(),
      templateIn: ({ folderId }) => {
        const found = folderId === null ? null : store.forFolder(folderId)
        return found && found !== USUAL_TEMPLATE ? found : usualTemplate(store, ctx.settings.get('enhance.template'))
      },
      setFolderTemplate: ({ folderId, templateId }) => store.setForFolder(folderId, templateId),
      saveTemplate: (i) => store.save(i),
      placeTemplate: ({ id, beside, where }) => store.place(id, beside, where),
      ruleSubjects: () => ({ repeating: rules.repeating(), company: rules.company() }),
      deleteTemplate: ({ id }) => {
        store.remove(id, appLanguage(ctx.settings))
        if (store.get(id)) return
        if (ctx.settings.get('enhance.template') === id) ctx.settings.set('enhance.template', '')
        const all = ctx.settings.get<TemplateRule[]>('enhance.rules'), left = all.filter((r) => r.templateId !== id)
        if (left.length < all.length) ctx.settings.set('enhance.rules', left)
      },
    })
    ctx.bus.on('recording.stopped', ({ noteId }) => w.expect(noteId))
    ctx.bus.on('recording.settled', ({ noteId }) => w.afterRecording(noteId))
    onUnlock(ctx, () => w.recover())
    ctx.bus.on('recording.started', ({ noteId }) => w.stop(noteId))
    ctx.bus.on('note.updated', ({ id, fields }) => { if (fields.includes('speakers') || fields.includes('hidden')) w.retold(id) })
    ctx.bus.on('note.trashed', ({ id }) => w.stop(id))
    ctx.bus.on('note.deleted', ({ id }) => w.stop(id))
    ctx.bus.on('setting.changed', ({ key }) => { if (key === 'app.language') store.seed(appLanguage(ctx.settings)); if (key === 'enhance.template' || key === 'enhance.rules') ctx.broadcast(enhanceContract, 'templatesChanged', null) })
    ctx.bus.on('library.restored', () => { store.seed(appLanguage(ctx.settings)); w.recover(); ctx.broadcast(enhanceContract, 'templatesChanged', null) })
  },
  start(ctx) { templates?.seed(appLanguage(ctx.settings)); writer?.recover() },
  busy: (ctx) => (ctx.use('enhance').busy() ? 'enhance_writing' : null),
  stop: () => writer?.leave(),
})
