import { BrowserWindow, screen } from 'electron'
import type { Rect } from '../../core/bounds'
import { floating, over, put } from '../../core/floating'
import { loadPage, mainWindow, quiet, tellOnly } from '../../core/window'
import type { CallPorts } from './calls'

const WIDTH = 344
const MARGIN = 16
/** between the card and another small window of the app */
const GAP = 8

const touch = (a: Rect, b: Rect): boolean => a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP

/**
 * The top right corner of a screen, and all of the card on it: lower, or further left, when one of the app's other small windows is
 * there. Everything is divisible by four: a whole number of dots also at 125, 150 and 175%, where Windows would make the window larger.
 */
export function corner(area: Rect, width: number, height: number, others: Rect[] = []): Rect {
  const up = (n: number) => Math.ceil(n / 4) * 4, down = (n: number) => Math.floor(n / 4) * 4
  const w = Math.min(up(width), down(area.width)), h = Math.min(up(height), down(area.height))
  const right = down(Math.max(area.x, area.x + area.width - w - MARGIN)), top = down(Math.max(area.y, Math.min(area.y + MARGIN, area.y + area.height - h)))
  const free = (r: Rect): boolean => !others.some((o) => touch(r, o))
  const places = [{ x: right, y: top }, ...others.map((o) => ({ x: right, y: up(o.y + o.height + GAP) })), ...others.map((o) => ({ x: down(o.x - GAP - w), y: top }))]
    .filter((p) => p.x >= area.x && p.y >= area.y && p.x + w <= area.x + area.width && p.y + h <= area.y + area.height)
  return { ...(places.find((p) => free({ ...p, width: w, height: h })) ?? { x: right, y: top }), width: w, height: h }
}

/** The small window that asks about a call, over the other programs. It never takes the keyboard from the conversation. */
export function cardWindow(): NonNullable<CallPorts['card']> {
  let win: BrowserWindow | null = null
  let area: Rect = { x: 0, y: 0, width: 0, height: 0 }
  let tall = 0
  // the page is drawn as large as the person made the app's text
  const zoom = (): number => { const main = mainWindow(); return main && !main.isDestroyed() ? main.webContents.getZoomFactor() : 1 }
  // the recording icon and what else floats over the other programs, wherever the person put it
  const others = (): Rect[] => BrowserWindow.getAllWindows().filter((w) => w !== win && w !== mainWindow() && w.isVisible() && w.isAlwaysOnTop()).map((w) => w.getBounds())
  const place = (): Rect => corner(area, WIDTH * zoom(), (tall || 160) * zoom(), others())
  // the screen that the person is using, as far as the pointer tells
  const look = (): void => { area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea }
  const settle = (): void => { if (win) { look(); put(win, place()) } }
  const close = (): void => {
    screen.off('display-removed', settle)
    screen.off('display-metrics-changed', settle)
    const old = win
    win = null; tall = 0
    old?.destroy()
  }
  return {
    open() {
      // a new window for each question: one hidden and shown again would show its old words for a moment
      close()
      try {
        look()
        // it may name a meeting, and is nobody else's business
        const created = win = floating(place(), true)
        tellOnly(created, (channel) => /^(app|calls):/.test(channel))
        // a test run puts nothing on the person's screen, and nothing in the way of the pointer
        if (quiet) { created.setOpacity(0); created.setIgnoreMouseEvents(true) }
        created.on('closed', () => { if (win === created) win = null })
        screen.on('display-removed', settle)
        screen.on('display-metrics-changed', settle)
        loadPage(created, '/call-card')
        return true
      } catch { close(); return false }
    },
    fits(height) {
      if (!win) return
      tall = height
      put(win, place())
      if (!win.isVisible()) win.showInactive()
    },
    close,
    pointed: () => !quiet && over(win),
  }
}
