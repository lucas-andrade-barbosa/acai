import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import { fitBounds, parseBounds, restoreMaximized } from './bounds'
import type { Settings } from './settings'

let main: BrowserWindow | null = null
let quitting = false
const dir = import.meta.dirname
/** test and automation runs never take the focus from whoever is using the computer */
export const quiet = process.env.ACAI_BACKGROUND === '1'

/** Loads one of the renderer's pages into a window; `hash` picks the route (`/home`, `/widget`...). */
export function loadPage(win: BrowserWindow, hash = '/'): void {
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`)
  else void win.loadFile(join(dir, '../renderer/index.html'), { hash })
}
export const webPreferences = { preload: join(dir, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: true } as const

/** The page's own colours (`--bg` in `styles/app.css`), for what Windows draws before and around the page. */
export const PAGE = { light: '#faf8fb', dark: '#262329' }
export type Theme = 'system' | 'light' | 'dark'
/** The computer's own parts of the windows (frame, menus, `prefers-color-scheme`) take the theme chosen in the app. */
export const applyTheme = (theme: Theme): void => { nativeTheme.themeSource = theme }
/** Windows draws a frame and an outline around the page: in the page's colour, the page is what is seen up to the rounded edge. */
function dress(win: BrowserWindow): void {
  const colour = PAGE[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']
  win.setBackgroundColor(colour)
  if (process.platform === 'win32') win.setAccentColor(colour)
}

/**
 * macOS draws its close, minimise and zoom buttons over the page. `titleBarOverlay` tells the page how much room they take
 * (`titlebar-area-*` in CSS), and none in full screen, where they are gone; the position centres them in the page's top bar.
 */
const MAC_BUTTONS = { titleBarOverlay: { height: 44 }, trafficLightPosition: { x: 14, y: 15 } }
/** macOS leaves a black screen behind a window hidden while it is in full screen: it leaves full screen first. */
function putAway(win: BrowserWindow): void {
  if (process.platform !== 'darwin' || !win.isFullScreen()) return win.hide()
  win.once('leave-full-screen', () => win.hide())
  win.setFullScreen(false)
}

const told = new WeakMap<BrowserWindow, (channel: string) => boolean>()
/** A small window is sent only the events it shows something of, so that what is said in a meeting does not go to all of them. */
export const tellOnly = (win: BrowserWindow, hears: (channel: string) => boolean): void => { told.set(win, hears) }
export const hears = (win: BrowserWindow, channel: string): boolean => told.get(win)?.(channel) ?? true

/** What closing the main window does now: hide it (tray), ask about quitting first, or close and quit. */
export type CloseAction = 'hide' | 'ask' | 'close'
let closing: { action(): CloseAction; ask(): void } = { action: () => 'close', ask: () => {} }
export const setClosing = (next: typeof closing): void => { closing = next }

/** What closing and quitting mean. Call once, before any window exists. */
export function installLifecycle(): void {
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => { if (closing.action() === 'close') app.quit() })
  app.on('activate', () => showMainWindow())
}

export interface MainWindowOptions {
  /** where the size and position are remembered */
  stateFile?: string
  /** start without showing, for the start-with-the-computer launch */
  hidden?: boolean
  /** a Mac is about to hide the window at its close button, or ⌘W, which the page does not see */
  hiding?(): void
  icon?: string
}

export function createMainWindow(settings: Settings, options: MainWindowOptions = {}): BrowserWindow {
  applyTheme(settings.get<Theme>('app.theme'))
  const { stateFile } = options
  let saved: ReturnType<typeof parseBounds> = null
  if (stateFile) { try { saved = parseBounds(readFileSync(stateFile, 'utf8')) } catch { /* first run */ } }
  const bounds = fitBounds(saved, screen.getAllDisplays().map((d) => d.workArea), screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, { width: 1200, height: 840 })
  const win = new BrowserWindow({
    ...bounds, minWidth: 420, minHeight: 480, show: false, title: 'Açaí', titleBarStyle: 'hidden', ...(process.platform === 'darwin' ? MAC_BUTTONS : {}),
    webPreferences, ...(options.icon ? { icon: options.icon } : {}),
  })
  main = win
  dress(win)
  // the person may choose another theme, or the computer change its own, while the window is open
  const again = () => dress(win)
  nativeTheme.on('updated', again)

  // a test run must not take the focus, which maximising does
  const maximizePending = quiet ? () => saved?.maximized === true : restoreMaximized(win, saved?.maximized === true)

  let timer: NodeJS.Timeout | undefined
  const save = () => {
    clearTimeout(timer)
    if (!stateFile || win.isDestroyed() || win.isMinimized()) return
    try { writeFileSync(stateFile, JSON.stringify({ ...win.getNormalBounds(), maximized: maximizePending() || win.isMaximized() })) } catch { /* not worth failing over */ }
  }
  const saveSoon = () => { clearTimeout(timer); timer = setTimeout(save, 500) }
  win.on('resize', saveSoon)
  win.on('move', saveSoon)

  win.once('ready-to-show', () => {
    if (options.hidden) return
    if (quiet) win.showInactive()
    else win.show()
  })
  win.on('close', (e) => {
    save()
    if (quitting) return
    const action = closing.action()
    if (action === 'close') return
    e.preventDefault()
    if (action !== 'hide') return closing.ask()
    if (process.platform === 'darwin') options.hiding?.()
    putAway(win)
  })
  // other windows (the recording bar) must not keep the app alive by themselves
  win.on('closed', () => { nativeTheme.off('updated', again); main = null; if (!quitting) app.quit() })
  loadPage(win)
  return win
}

export const mainWindow = (): BrowserWindow | null => main
export function showMainWindow(): void {
  if (!main) return
  if (main.isMinimized()) main.restore()
  if (quiet) main.showInactive()
  else { main.show(); main.focus() }
}
