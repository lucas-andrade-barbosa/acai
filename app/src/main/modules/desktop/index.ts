import { join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, session, Tray, type MenuItemConstructorOptions } from 'electron'
import { desktopContract } from '@shared/contracts/desktop'
import type { Ctx } from '../../core/module'
import { mainWindow, quiet, setClosing, showMainWindow } from '../../core/window'
import { desktopModule, type DesktopPorts } from './desktop'
import { APP_ID } from '../../core/app-id'
import { adoptLoginItem, writeLoginItem, type LoginApi } from './login'
import { appImage, autostartFile, linuxLogin, repairLogin } from './login-linux'
import { trayIcon, type Item } from './menus'
import { systemAsker, trayWatch, type TrayWatch } from './tray-linux'

const build = (items: Item[]): Menu => Menu.buildFromTemplate(items as MenuItemConstructorOptions[])

/** The start with the computer. Electron does nothing about it on Linux. */
function loginApi(ctx: Ctx): LoginApi {
  if (process.platform === 'linux') {
    const entry = { isPackaged: app.isPackaged, file: autostartFile(process.env, APP_ID), program: appImage(process.env, process.execPath) ?? process.execPath }
    try { repairLogin(entry, ctx.fake) } catch (e) { ctx.log.warn('the start with the computer could not be repaired', { code: (e as NodeJS.ErrnoException).code }) }
    return linuxLogin(entry)
  }
  adoptLoginItem({ isPackaged: app.isPackaged, exe: process.execPath, get: () => app.getLoginItemSettings(), set: (settings) => app.setLoginItemSettings(settings) }, ctx.fake, APP_ID)
  return { isPackaged: app.isPackaged, get: () => app.getLoginItemSettings(), set: (settings) => app.setLoginItemSettings(settings) }
}

/** A start nobody would see, where there is no tray to open the app from. */
async function showWithoutTray(watch: TrayWatch): Promise<void> {
  if (await watch.settle()) return
  const window = mainWindow()
  // the person may have opened it meanwhile
  if (!window || window.isDestroyed() || window.isVisible() || window.isMinimized()) return
  window.showInactive()
  window.minimize()
}

function electronPorts(ctx: Ctx): DesktopPorts {
  const login = loginApi(ctx)
  const icon = (name: string) => nativeImage.createFromPath(join(ctx.paths.resources, 'icons', name))
  let tray: Tray | null = null
  let lastMenu = ''
  // a test run draws no icon, and is told by ACAI_TRAY=0 to act as where none is shown
  const answer = { text: String(process.env.ACAI_TRAY !== '0') }
  const watch = process.platform !== 'linux' ? null : trayWatch(quiet ? { ask: async () => answer, askNow: () => answer } : systemAsker, (shown) => {
    ctx.broadcast(desktopContract, 'trayChanged', { shown })
    // an icon made while nobody showed them stays unseen: the next one is made anew
    if (shown && tray) { tray.destroy(); tray = null; lastMenu = '' }
  }, quiet ? { tries: 1, pause: 0 } : {})
  if (watch) {
    app.on('browser-window-focus', () => void watch.look())
    if (process.argv.includes('--hidden')) void app.whenReady().then(() => showWithoutTray(watch))
  }
  return {
    locale: () => app.getLocale(),
    tray({ menu, tooltip, recording }) {
      // a test run draws nothing in the person's notification area, but lets the test see and use the menu
      if (quiet) { (globalThis as { acaiTray?: unknown }).acaiTray = { menu, tooltip }; return }
      if (!tray) {
        tray = new Tray(icon(trayIcon(process.platform, recording)))
        // macOS opens the menu on a click by itself; bringing the window up as well would cover what the person asked for
        if (process.platform !== 'darwin') tray.on('click', () => showMainWindow())
      }
      // rebuilding an identical menu would close it under the person's pointer
      const key = JSON.stringify([tooltip, recording, menu])
      if (key === lastMenu) return
      lastMenu = key
      tray.setImage(icon(trayIcon(process.platform, recording)))
      tray.setToolTip(tooltip)
      tray.setContextMenu(build(menu))
    },
    ...(watch ? { trayShown: watch.shown } : {}),
    loginItem(open, hidden, changed) {
      writeLoginItem(login, ctx.fake, open, hidden, changed)
      // macOS can refuse the entry, or leave it waiting for the person to allow it, without saying so here
      if (process.platform === 'darwin' && app.isPackaged && !ctx.fake && open) {
        const { status } = app.getLoginItemSettings()
        if (status !== 'enabled') ctx.log.warn('the system did not turn the login item on', { status })
      }
    },
    appMenu: (menu) => Menu.setApplicationMenu(build(menu)),
    spellLanguages(languages) {
      const available = session.defaultSession.availableSpellCheckerLanguages
      const wanted = languages.filter((l) => available.includes(l))
      if (wanted.length && process.platform !== 'darwin') session.defaultSession.setSpellCheckerLanguages(wanted)
    },
    contextMenu(make) {
      app.on('web-contents-created', (_e, contents) => contents.on('context-menu', (_event, params) => {
        const items = make(params, {
          replace: (word) => contents.replaceMisspelling(word),
          addWord: (word) => { contents.session.addWordToSpellCheckerDictionary(word) },
          copyText: (text) => { void clipboard.writeText(text) },
        })
        const window = BrowserWindow.fromWebContents(contents)
        if (items.length && window) build(items).popup({ window })
      }))
    },
    async confirm({ title, detail, confirm, cancel }) {
      // nobody is there to answer in a test run
      if (quiet) return true
      const options = { type: 'warning' as const, title: 'Açaí', message: title, detail, buttons: [confirm, cancel], defaultId: 1, cancelId: 1, noLink: true }
      const window = mainWindow()
      showMainWindow()
      return (await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))).response === 0
    },
    closing: (action, ask) => setClosing({ action, ask }),
    show: () => showMainWindow(),
    quit: () => app.quit(),
    dev: !app.isPackaged,
    dispose() { watch?.stop(); tray?.destroy(); tray = null },
  }
}

export default desktopModule(electronPorts)
