import { BrowserWindow, screen } from 'electron'
import type { Rect } from './bounds'
import { webPreferences } from './window'

/** A small window above the others, in no list of windows, that never pulls the keyboard away. Its page draws the solid background and the rounded edge. */
export function floating(bounds: Rect, hidden: boolean): BrowserWindow {
  const win = new BrowserWindow({
    ...bounds, title: 'Açaí', frame: false, transparent: true, hasShadow: false, show: false,
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true,
    focusable: false, alwaysOnTop: true, webPreferences,
  })
  // at a scale such as 125%, a window is made a few dots larger than asked for
  win.setBounds(bounds)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setContentProtection(hidden)
  return win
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
  const p = screen.getCursorScreenPoint(), b = win.getBounds()
  return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
}
