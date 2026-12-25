import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, safeStorage, session, type Session } from 'electron'
import { APP_ID } from './core/app-id'
import { Host } from './core/host'
import { failedToStart, now } from './core/early'
import { reloadBudget, stopOnce } from './core/lifecycle'
import { throughX11 } from './core/linux'
import { logger } from './core/log'
import type { MainModule, Paths } from './core/module'
import { linuxCipher } from './core/secrets-linux'
import { safeError } from './core/uncaught'
import { createMainWindow, hears, installLifecycle, showMainWindow, quiet } from './core/window'
import { setSystemLocale } from './language'
import { startsHidden } from './modules/desktop/login'

/** Every folder in modules/ with an index.ts is a feature. Adding one needs no change here. */
const found = import.meta.glob<MainModule>('./modules/*/index.ts', { eager: true, import: 'default' })
const fake = process.env.ACAI_FAKE === '1'
const log = logger('main')

if (!app.requestSingleInstanceLock()) app.quit()
else if (!throughX11()) {
  let host: Host | undefined
  let quit: (() => Promise<void>) | undefined
  let stopped = false
  app.on('second-instance', () => showMainWindow())
  // the desktop module says when closing the window leaves the app in the tray
  installLifecycle()
  // a test run plays nothing on the person's computer; this must be said before the app is ready
  if (quiet) app.commandLine.appendSwitch('disable-audio-output')
  // Windows needs this to show our notifications under our name
  app.setAppUserModelId(APP_ID)
  app.on('before-quit', (e) => {
    // once everything has stopped, a quit asked for while leaving (a window closing) must go through
    if (!quit || stopped) return
    // every quit waits for the same stop, also a second one asked for while it runs
    e.preventDefault()
    void quit()
  })
  // nothing in the app may open windows or leave the app's own page
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (e) => e.preventDefault())
    contents.on('will-attach-webview', (e) => e.preventDefault())
    const mayReload = reloadBudget()
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit' || !mayReload()) return
      log.warn('a page stopped working and is loaded again', { reason: details.reason })
      setImmediate(() => { if (!contents.isDestroyed()) contents.reload() })
    })
  })

  // no page may use the microphone, the camera, the screen or anything else that asks; the recorder's own session says what it needs
  const strict = (s: Session): void => {
    const harmless = (permission: string): boolean => permission === 'clipboard-sanitized-write' || permission === 'fullscreen'
    s.setPermissionRequestHandler((_w, permission, allow) => allow(harmless(permission)))
    s.setPermissionCheckHandler((_w, permission) => harmless(permission))
  }
  app.on('session-created', strict)

  void app.whenReady().then(async () => {
    strict(session.defaultSession)
    const userData = app.getPath('userData')
    const paths: Paths = {
      userData, attachments: join(userData, 'attachments'), audio: join(userData, 'audio'), models: process.env.ACAI_MODELS_DIR ?? join(userData, 'models'),
      logs: join(userData, 'logs'), resources: app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
    }
    for (const dir of [paths.attachments, paths.audio, paths.models, paths.logs]) mkdirSync(dir, { recursive: true })
    setSystemLocale(app.getLocale())
    host = new Host(Object.values(found), {
      dbPath: join(userData, 'acai.sqlite'), paths, fake,
      cipher: process.platform === 'linux' ? linuxCipher(safeStorage) : { available: () => safeStorage.isEncryptionAvailable(), encrypt: (t) => safeStorage.encryptString(t), decrypt: (b) => safeStorage.decryptString(b) },
      send: (channel, payload) => { for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed() && hears(w, channel)) w.webContents.send('acai:event', channel, payload) },
    })
    now.language = () => host!.settings.all()['app.language']
    // the two lines tell a quit that stopped half way from a process that stayed after it
    quit = stopOnce(() => { now.phase = 'quitting'; log.info('quitting'); return host!.stop() }, () => { stopped = true; log.info('stopped'); app.exit(0) }, (e) => log.error('failed to stop', safeError(e)))
    ipcMain.handle('acai:invoke', (e, channel: unknown, input: unknown) => {
      // only the app's own pages may call in
      if (e.senderFrame !== e.sender.mainFrame) return { ok: false, error: { code: 'forbidden', message: 'not allowed' } }
      return host!.invoke(String(channel), input, e.sender.id)
    })
    const { settings } = host
    const hidden = startsHidden({ argv: process.argv, platform: process.platform, setting: (key) => settings.get(key), openedAtLogin: () => app.getLoginItemSettings().wasOpenedAtLogin })
    const window = createMainWindow(settings, {
      stateFile: join(userData, 'window.json'), hidden, icon: join(paths.resources, 'icons', 'icon.png'),
      hiding: () => host!.bus.emit('app.windowHiding', {}),
    })
    now.phase = 'running'
    // Windows shutting down or signing out does not go through `before-quit`
    window.on('query-session-end', () => host!.bus.emit('app.sessionEnd', { stage: 'asked' }))
    window.on('session-end', () => { host!.bus.emit('app.sessionEnd', { stage: 'ending' }); void quit?.() })
    await host.start()
    log.info('ready', { version: app.getVersion(), modules: Object.keys(found).length, fake })
  }).catch(failedToStart)
}
