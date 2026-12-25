import { app, BrowserWindow, dialog, protocol, shell } from 'electron'
import { AppError } from '@shared/contract'
import { attachmentsContract } from '@shared/contracts/attachments'
import { defineModule } from '../../core/module'
import { asksFirst, plainName } from './open'
import { serve } from './serve'
import { Attachments, IMAGE_TYPES, migrations } from './service'

// must run before the app is ready, which is when modules are loaded
protocol.registerSchemesAsPrivileged([{ scheme: 'acai-file', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }])

let daily: NodeJS.Timeout | undefined

export default defineModule({
  id: 'attachments',
  migrations,
  setup(ctx) {
    const files = new Attachments(ctx.db, ctx.paths.attachments, (noteId) => ctx.broadcast(attachmentsContract, 'changed', { noteId }))
    ctx.provide('attachments', files)
    ctx.bus.on('note.deleted', ({ id }) => files.forget(id))
    ctx.bus.on('note.updated', ({ id, fields }) => { if (fields.includes('userDoc') || fields.includes('aiDoc')) files.track(id) })
    ctx.bus.on('library.restored', () => { files.closeCopies(); files.waitAgain() })
    ctx.handle(attachmentsContract, {
      list: ({ noteId }) => files.list(noteId),
      add: ({ noteId, name, mime, data, asFile }) => files.add(noteId, { name, mime, data, kind: mime in IMAGE_TYPES && !asFile ? 'image' : 'file' }),
      remove: ({ id }) => files.remove(id),
      open: async ({ id, sure }) => {
        const ending = asksFirst(files.get(id).name)
        if (ending !== null && !sure) return { opened: false, asks: ending }
        const problem = await shell.openPath(files.copyToOpen(id))
        // the message has the path of the file
        if (problem) throw new AppError('attachment_not_opened', 'Windows could not open this file.')
        return { opened: true }
      },
      saveCopy: async ({ id }, { senderId }) => {
        const file = files.get(id)
        const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === senderId)
        const options = { defaultPath: `${app.getPath('downloads')}/${plainName(file.name)}` }
        const { filePath } = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
        if (!filePath) return false
        await files.saveTo(id, filePath)
        return true
      },
    })
  },
  start(ctx) {
    const files = ctx.use('attachments') as Attachments
    const left = files.sweep()
    if (left) ctx.log.info('files of deleted notes removed', { count: left })
    const check = (remove: boolean) => files.checkUnused(remove).then((count) => { if (count) ctx.log.info('files that no text shows removed', { count }) }, (e: unknown) => ctx.log.error('unused files were not checked', e))
    void check(true)
    daily = setInterval(() => void check(false), 86_400_000)
    // acai-file://attachment/<id>: only files the database knows, never a path from the page
    protocol.handle('acai-file', async (request) => {
      const url = new URL(request.url)
      if (url.hostname !== 'attachment') return new Response(null, { status: 404 })
      try {
        const file = files.get(url.pathname.slice(1))
        files.seen(file.id)
        return await serve(file, [ctx.paths.attachments, ctx.paths.audio], request.headers.get('range'))
      } catch { return new Response(null, { status: 404 }) }
    })
  },
  stop() { clearInterval(daily) },
})
