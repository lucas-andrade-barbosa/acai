import { app, BrowserWindow, dialog, powerMonitor, session, shell } from 'electron'
import { again } from '../../core/linux'
import type { Ctx } from '../../core/module'
import { mainWindow } from '../../core/window'
import { privacyModule, type PrivacyPorts } from './privacy'

export function electronPorts(ctx: Ctx): PrivacyPorts {
  return {
    async pickFolder(title) {
      // a test run has nobody to answer a dialog
      if (ctx.fake && process.env.ACAI_PRIVACY_EXPORT_DIR) return process.env.ACAI_PRIVACY_EXPORT_DIR
      const options = { title, properties: ['openDirectory' as const, 'createDirectory' as const] }
      const window = mainWindow()
      const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options))
      return picked.canceled ? null : picked.filePaths[0] ?? null
    },
    async openFolder(path) {
      if (process.env.ACAI_BACKGROUND === '1') return
      if (await shell.openPath(path)) ctx.log.warn('could not open the data folder')
    },
    async clearWebData() {
      await session.defaultSession.clearStorageData()
      await session.defaultSession.clearCache()
      // words the person taught the spell checker are their data too, and clearing storage leaves them
      for (const word of await session.defaultSession.listWordsInSpellCheckerDictionary()) session.defaultSession.removeWordFromSpellCheckerDictionary(word)
    },
    relaunch() {
      // demo and test runs must not leave a second process behind: reloading the pages is enough there
      if (ctx.fake) { setImmediate(() => { for (const w of BrowserWindow.getAllWindows()) w.webContents.reload() }); return }
      // nor the link this run was started with, which would be followed again
      app.relaunch(again(process.argv.slice(1).filter((a) => a !== '--hidden' && !/^acai:/i.test(a))))
      app.exit(0)
    },
    idleSeconds: () => (ctx.fake ? Number(process.env.ACAI_PRIVACY_IDLE_SECONDS ?? 0) : powerMonitor.getSystemIdleTime()),
    onScreenLock(fn) {
      // going to sleep does not always lock the Windows session first
      powerMonitor.on('lock-screen', fn)
      powerMonitor.on('suspend', fn)
      return () => { powerMonitor.off('lock-screen', fn); powerMonitor.off('suspend', fn) }
    },
    now: () => Date.now(),
  }
}

export default privacyModule(electronPorts)
