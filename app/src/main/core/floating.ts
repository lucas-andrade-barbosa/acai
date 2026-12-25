import { BrowserWindow, screen } from 'electron'
import type { Rect } from './bounds'
import { webPreferences } from './window'

/** A small window above the others, in no list of windows, that never pulls the keyboard away. Its page draws the solid background and the rounded edge. */
export function floating(bounds: Rect, hidden: boolean): BrowserWindow {
  const mac = process.platform === 'darwin'
  const win = new BrowserWindow({
    ...bounds, title: 'Açaí', frame: false, transparent: true, hasShadow: false, show: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true,
    focusable: false, alwaysOnTop: true, webPreferences,
    // macOS: a panel is pressed and typed into without bringing the app forward, and the first press already counts
    ...(mac ? { type: 'panel', acceptFirstMouse: true } : {}),
  })
  // at a scale such as 125%, a window is made a few dots larger than asked for
  win.setBounds(bounds)
  win.setAlwaysOnTop(true, 'screen-saver')
  // without `skipTransformProcessType`, macOS takes the app's icon out of the Dock
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  if (mac) {
    win.excludedFromShownWindowsMenu = true
    // ⌘W is the menu's "Close window", which is not meant for this one
    win.webContents.on('before-input-event', (e, input) => { if (input.meta && input.key.toLowerCase() === 'w') e.preventDefault() })
  }
  win.setContentProtection(hidden)
  if (process.platform === 'linux') notePointer(win)
  return win
}
/** Linux tells where the pointer is only while it is over the app's own windows: once it leaves for another program, the last place stays. The page's own events are right. */
const under = new WeakSet<BrowserWindow>()
function notePointer(win: BrowserWindow): void {
  win.webContents.on('input-event', (_e, { type }) => { if (type === 'mouseLeave') under.delete(win); else if (type.startsWith('mouse')) under.add(win) })
  win.on('hide', () => { under.delete(win) })
}
/** a window made with a fixed size takes a new one only like this */
export function put(win: BrowserWindow, bounds: Rect): void {
  win.setResizable(true)
  win.setBounds(bounds)
  // on its way to a screen with another scale, the size is first counted in the old one
  const now = win.getBounds()
  if (Math.abs(now.width - bounds.width) > 4 || Math.abs(now.height - bounds.height) > 4) win.setBounds(bounds)
  win.setResizable(false)
}
export const over = (win: BrowserWindow | null): boolean => {
  if (!win?.isVisible()) return false
  if (process.platform === 'linux') return under.has(win)
  const p = screen.getCursorScreenPoint(), b = win.getBounds()
  return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
}
/** Linux knows no opacity: there a window is kept unseen by giving it the shape of one dot, in the corner that is rounded away. */
export const veiled = (win: BrowserWindow): Pick<BrowserWindow, 'isDestroyed' | 'setOpacity' | 'showInactive'> => process.platform !== 'linux' ? win : {
  isDestroyed: () => win.isDestroyed(),
  setOpacity(to) { win.setOpacity(to); win.setShape(to ? [] : [{ x: 0, y: 0, width: 1, height: 1 }]) },
  showInactive: () => win.showInactive(),
}
