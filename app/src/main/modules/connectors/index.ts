import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { BUSY, connectorsContract } from '@shared/contracts/connectors'
import { defineModule, type Ctx, type MainModule } from '../../core/module'
import { realHttp } from '../../lib/http'
import { fakeHttp, providers } from './registry'
import { Connectors, MIGRATIONS, type ConnectorDeps } from './service'
import { forMail, forWhatsApp } from './note'

async function openInBrowser(url: string): Promise<void> {
  const { shell } = await import('electron')
  await shell.openExternal(url)
}

/** In demo runs there is no dialog: a folder inside the app's own data stands in. */
function folderPicker(ctx: Ctx): () => Promise<string | null> {
  return async () => {
    if (ctx.fake) {
      const folder = join(ctx.paths.userData, 'demo-folder')
      mkdirSync(folder, { recursive: true })
      return folder
    }
    const { dialog, BrowserWindow } = await import('electron')
    const window = BrowserWindow.getFocusedWindow()
    const options = { properties: ['openDirectory' as const, 'createDirectory' as const] }
    const result = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options))
    return result.canceled ? null : result.filePaths[0] ?? null
  }
}

/** A factory, so tests can stand in for the network, the browser and the clock. */
export function connectorsModule(deps: Partial<ConnectorDeps> = {}): MainModule {
  let service: Connectors | undefined
  return defineModule({
    id: 'connectors',
    migrations: MIGRATIONS,
    settings: {
      'connectors.lastDestination': z.unknown().default(null),
      /** where the person's own mail is; null until chosen */
      'connectors.mailWith': z.enum(['gmail', 'outlook', 'outlookHome', 'program']).nullable().default(null),
    },
    setup(ctx) {
      const connectors = (service = new Connectors(ctx, {
        providers: deps.providers ?? providers,
        // demo runs answer every request from the stand-ins: nothing leaves the computer
        http: deps.http ?? (ctx.fake ? fakeHttp() : realHttp),
        open: deps.open ?? openInBrowser,
        now: deps.now ?? Date.now,
        pickFolder: deps.pickFolder ?? folderPicker(ctx),
      }, {
        changed: () => ctx.broadcast(connectorsContract, 'changed', null),
        outdated: (id, rule, noteId) => ctx.bus.emit('delivery.outdated', { id, rule, noteId }),
        delivered: (id, status, rule) => {
          ctx.broadcast(connectorsContract, 'delivered', { id, status })
          ctx.bus.emit('delivery.finished', { id, status, rule })
        },
      }))
      ctx.provide('connectors', connectors)
      ctx.bus.on('note.trashed', ({ id }) => connectors.noteTrashed(id))
      ctx.bus.on('note.deleted', () => connectors.forgetRedacted())
      ctx.bus.on('note.updated', ({ fields }) => { if (fields.includes('transcript')) connectors.forgetRedacted() })
      ctx.bus.on('note.mentions', ({ id, was, now }) => connectors.renamed(id, was, now))
      // what waited for the note to be finished goes; later, since a status can change in the middle of a transaction
      ctx.bus.on('note.status', ({ status }) => { if (!BUSY.includes(status)) setImmediate(() => connectors.pump()) })
      ctx.bus.on('library.restored', () => { connectors.cancelQueued(); connectors.forgetRedacted(); connectors.markWithoutKey() })
      ctx.handle(connectorsContract, {
        catalog: () => connectors.catalog(),
        connect: ({ provider, fields }) => connectors.connect(provider, fields),
        cancelConnect: () => connectors.cancelConnect(),
        pickFolder: () => connectors.pickFolder(),
        test: ({ connectionId }) => connectors.test(connectionId),
        disconnect: ({ connectionId }) => connectors.disconnect(connectionId),
        choices: ({ connectionId, action, option, ...by }) => connectors.choices(connectionId, action, option, by),
        tasks: ({ noteId }) => connectors.tasks(noteId),
        former: ({ noteId, ...where }) => connectors.former(noteId, where),
        compare: ({ noteId, ...where }) => connectors.compare(noteId, where),
        preview: ({ noteId, ...where }) => connectors.preview(noteId, where),
        send: ({ noteId, previewHash, ...destination }) => connectors.send(noteId, destination, previewHash),
        lastDestination: () => connectors.lastDestination(),
        whatsappText: ({ noteId }) => forWhatsApp(ctx, noteId),
        mailText: ({ noteId }) => forMail(ctx, noteId),
        history: (filter) => connectors.history(filter),
        delivery: ({ id }) => connectors.delivery(id),
        retry: ({ id }) => connectors.retry(id),
        updatePreview: ({ id }) => connectors.updatePreview(id),
        update: ({ id, previewHash, records }) => connectors.update(id, previewHash, records),
        cancel: ({ id }) => { connectors.cancel(id) },
      })
    },
    start() { service?.start() },
    busy: (ctx) => ((ctx.use('connectors') as Connectors).busy() ? 'delivery_sending' : null),
    async stop() {
      service?.stop()
      await service?.idle()
    },
  })
}

export default connectorsModule()
