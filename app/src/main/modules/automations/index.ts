import { automationsContract } from '@shared/contracts/automations'
import { defineModule, type MainModule } from '../../core/module'
import { Automations, MIGRATIONS } from './service'

/** A factory, so each app in a test gets its own. `onService` hands it the service; `gatherMs`: how long after the last one notes still count as filed together; `slipMs`: how long a recording goes on before its notice is posted. */
export function automationsModule({ gatherMs = 1000, slipMs = 10_000, onService }: { gatherMs?: number; slipMs?: number; onService?: (service: Automations) => void } = {}): MainModule {
  let service: Automations | undefined
  return defineModule({
    id: 'automations',
    migrations: MIGRATIONS,
    setup(ctx) {
      const automations = (service = new Automations(ctx, () => ctx.broadcast(automationsContract, 'changed', null), { gather: gatherMs, slip: slipMs }))
      onService?.(automations)
      ctx.provide('automations', automations)
      ctx.bus.on('note.seriesFiled', ({ id }) => automations.justFiled(id))
      const failed = (e: unknown): void => ctx.log.error('automation failed', e)
      ctx.bus.on('note.enhanced', ({ id }) => automations.happened(id, { kind: 'ready' }))
      ctx.bus.on('note.folderAdded', ({ id, folderId }) => automations.happened(id, { kind: 'folder', targetId: folderId }))
      ctx.bus.on('note.tagAdded', ({ id, tagId }) => automations.happened(id, { kind: 'tag', targetId: tagId }))
      ctx.bus.on('note.edited', ({ id }) => automations.happened(id, { kind: 'edited' }))
      for (const event of ['note.edited', 'note.enhanced'] as const) ctx.bus.on(event, ({ id }) => automations.follow(id))
      ctx.bus.on('note.shared', ({ id }) => automations.happened(id, { kind: 'shared' }))
      // later, since a note can be created, and its status change, in the middle of a transaction
      ctx.bus.on('note.created', ({ id }) => { setImmediate(() => { automations.created(id).catch(failed) }) })
      ctx.bus.on('note.status', ({ id, status }) => { setImmediate(() => { automations.settled(id, status).catch(failed) }) })
      // after every listener of the same event: the calendar ties the note to its event, and files it with its series
      ctx.bus.on('recording.started', ({ noteId }) => { setImmediate(() => { try { automations.recordingBegan(noteId) } catch (e) { failed(e) } }) })
      ctx.bus.on('recording.stopped', ({ noteId }) => { automations.recordingEnded(noteId) })
      ctx.bus.on('delivery.outdated', ({ id, rule, noteId }) => automations.outdated(id, rule, noteId))
      ctx.bus.on('delivery.finished', ({ id, rule, status }) => {
        if (!rule) return
        automations.finished(rule, status)
        // later: what was created is written down after this is said
        if (status === 'done') setImmediate(() => { try { automations.arrived(id) } catch (e) { failed(e) } })
      })
      // the restored history does not know what went out after the backup was made
      ctx.bus.on('library.restored', () => { automations.pauseAll('restored') })
      ctx.handle(automationsContract, {
        list: () => automations.list(),
        save: (input) => automations.save(input),
        setEnabled: ({ id, enabled }) => automations.setEnabled(id, enabled),
        remove: ({ id }) => automations.remove(id),
        runs: ({ limit }) => automations.runs(limit),
        notices: ({ noteId }) => automations.notices(noteId),
        sendNow: ({ id }) => automations.sendNow(id),
        asking: () => automations.asking(),
        answer: ({ id, send, runs }) => automations.answer(id, send, runs),
      })
    },
    start() { service!.start() },
    stop() { service?.stop() },
  })
}

export default automationsModule()
