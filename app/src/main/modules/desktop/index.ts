import { join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, session, Tray, type MenuItemConstructorOptions } from 'electron'
import type { Ctx } from '../../core/module'
import { mainWindow, quiet, setClosing, showMainWindow } from '../../core/window'
import { desktopModule, type DesktopPorts } from './desktop'
import { APP_ID } from '../../core/app-id'
import { adoptLoginItem, writeLoginItem } from './login'
import type { Item } from './menus'

const build = (items: Item[]): Menu => Menu.buildFromTemplate(items as MenuItemConstructorOptions[])

function electronPorts(ctx: Ctx): DesktopPorts {
  adoptLoginItem({ isPackaged: app.isPackaged, exe: process.execPath, get: () => app.getLoginItemSettings(), set: (settings) => app.setLoginItemSettings(settings) }, ctx.fake, APP_ID)
  const icon = (name: string) => nativeImage.createFromPath(join(ctx.paths.resources, 'icons', name))
  let tray: Tray | null = null
  let lastMenu = ''
  return {
    locale: () => app.getLocale(),
    tray({ menu, tooltip, recording }) {
      // a test run draws nothing in the person's notification area, but lets the test see and use the menu
      if (quiet) { (globalThis as { acaiTray?: unknown }).acaiTray = { menu, tooltip }; return }
      if (!tray) {
        tray = new Tray(icon('tray.png'))
        tray.on('click', () => showMainWindow())
      }
      // rebuilding an identical menu would close it under the person's pointer
      const key = JSON.stringify([tooltip, recording, menu])
      if (key === lastMenu) return
      lastMenu = key
      tray.setImage(icon(recording ? 'tray-rec.png' : 'tray.png'))
      tray.setToolTip(tooltip)
      tray.setContextMenu(build(menu))
    },
    loginItem(open, hidden, changed) {
      writeLoginItem({ isPackaged: app.isPackaged, get: () => app.getLoginItemSettings(), set: (settings) => app.setLoginItemSettings(settings) }, ctx.fake, open, hidden, changed)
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
    dispose() { tray?.destroy(); tray = null },
  }
}

export default desktopModule(electronPorts)
