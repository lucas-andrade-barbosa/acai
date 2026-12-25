import { z } from 'zod'
import { aroundContract } from '@shared/contracts/around'
import { defineModule } from '../../core/module'
import { onUnlock } from '../../lock'
import { Around } from './service'

let around: Around | undefined
let timer: NodeJS.Timeout | undefined

export default defineModule({
  id: 'around',
  migrations: [{
    id: 'around/001-texts',
    sql: `CREATE TABLE around_briefs (event_id TEXT PRIMARY KEY, starts_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE around_followups (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE TABLE around_owed (note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE);
-- a brief quotes its notes: it does not outlive one that is deleted for good
CREATE TRIGGER around_note_gone AFTER DELETE ON notes BEGIN DELETE FROM around_briefs WHERE instr(data, OLD.id) > 0; END;`,
  }, {
    id: 'around/002-picks',
    sql: `CREATE TABLE around_picks (event_id TEXT NOT NULL, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, use INTEGER NOT NULL, PRIMARY KEY (event_id, note_id));
CREATE TABLE around_tries (event_id TEXT PRIMARY KEY, tries INTEGER NOT NULL, at INTEGER NOT NULL);`,
  }],
  settings: {
    /** the AI server (service, model, address) the person agreed to send to without asking each time; empty: off */
    'around.autoBriefs': z.string().max(700).default(''),
    'around.autoFollowUps': z.string().max(700).default(''),
  },
  setup(ctx) {
    const a = around = new Around(ctx, () => ctx.broadcast(aroundContract, 'changed', null))
    ctx.provide('around', a)
    ctx.handle(aroundContract, {
      brief: ({ eventId }) => a.brief(eventId),
      prepare: ({ eventId }) => a.prepare(eventId),
      followUp: ({ noteId }) => a.followUp(noteId),
      writeFollowUp: ({ noteId }) => a.writeFollowUp(noteId),
      saveFollowUp: ({ noteId, subject, body }) => a.save(noteId, subject, body),
      setNote: ({ eventId, noteId, use }) => a.setNote(eventId, noteId, use),
      candidates: ({ eventId, query }) => a.candidates(eventId, query),
      status: () => a.status(),
      setAuto: ({ kind, on, consent }) => a.setAuto(kind, on, consent),
    })
    ctx.bus.on('note.enhanced', ({ id }) => a.enhanced(id))
    ctx.bus.on('calendar.synced', () => a.soon())
    onUnlock(ctx, () => { a.goOn(); a.soon() })
    ctx.bus.on('privacy.lockChanged', ({ locked }) => { if (locked) a.stop() })
    // turned off, or the server is another one now
    ctx.bus.on('setting.changed', ({ key }) => { if (/^(ai|around)\./.test(key)) a.recheck() })
    // a line redacted or hidden takes what was made from it at once, not when next looked at
    ctx.bus.on('note.updated', ({ id }) => a.sweep(id))
    ctx.bus.on('note.trashed', ({ id }) => a.sweep(id))
    // what a backup says was waiting is not sent now
    ctx.bus.on('library.restored', () => { ctx.db.run('DELETE FROM around_owed') })
  },
  start() {
    around?.goOn()
    around?.soon()
    timer = setInterval(() => around?.soon(), 5 * 60_000)
  },
  busy: (ctx) => ((ctx.use('around') as Around).busy() ? 'around_writing' : null),
  async stop() { clearInterval(timer); await around?.leave() },
})
