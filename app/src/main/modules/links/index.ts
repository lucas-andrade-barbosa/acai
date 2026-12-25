import { app, dialog } from 'electron'
import type { Ctx } from '../../core/module'
import { mainWindow, quiet } from '../../core/window'
import { linksModule, type LinkPorts } from './links'
import { linkArgs } from './parse'
import { registerLinks, xdgMime } from './register-linux'

/**
 * Listened to as soon as this file loads: macOS sends `open-url` before the app is ready, and whatever arrives
 * before the module starts is kept for it.
 */
const early: string[] = []
let deliver = (raw: string): void => { if (early.length < 5) early.push(raw) }
app.on('open-url', (e, url) => { e.preventDefault(); deliver(url) })
app.on('second-instance', (_e, argv) => { linkArgs(argv).slice(0, 1).forEach(deliver) })

function electronPorts(ctx: Ctx): LinkPorts {
  return {
    argv: process.argv,
    onLink(fn) {
      deliver = fn
      early.splice(0).forEach(fn)
    },
    async confirm({ title, detail, confirm, cancel }) {
      // Enter and Esc both cancel: a link must never start a recording by accident
      const options = { type: 'question' as const, title: 'Açaí', message: title, detail, buttons: [confirm, cancel], defaultId: 1, cancelId: 1, noLink: true }
      // a test run has nobody to answer
      if (quiet) return false
      const window = mainWindow()
      return (await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))).response === 0
    },
    register() {
      // on Linux Electron would name an entry that may not exist, at every start, over what the person chose
      if (process.platform !== 'linux') { app.setAsDefaultProtocolClient('acai'); return }
      // the error has the person's folders in it
      registerLinks({ env: process.env, exe: process.execPath, setDefault: xdgMime }).catch((e: NodeJS.ErrnoException) => ctx.log.warn('acai:// could not be registered', { code: e.code }))
    },
    packaged: app.isPackaged,
    now: () => Date.now(),
  }
}

export default linksModule(electronPorts)
