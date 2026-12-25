export interface Rect { x: number; y: number; width: number; height: number }
export interface Size { width: number; height: number }

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/** enough of the top edge is on this screen to grab the window and move it */
const reachable = (r: Rect, area: Rect): boolean =>
  Math.min(r.x + r.width, area.x + area.width) - Math.max(r.x, area.x) >= 100 && r.y >= area.y - 12 && r.y <= area.y + area.height - 40

/**
 * Where a window opens: the remembered place while it can still be reached on some screen (screens get unplugged),
 * else centred on `current`. Never larger than the screen's work area.
 */
export function fitBounds(saved: Rect | null, areas: Rect[], current: Rect, size: Size): Rect {
  const home = saved && areas.filter((a) => reachable(saved, a)).sort((a, b) => overlap(saved, b) - overlap(saved, a))[0]
  const area = home || current
  const width = Math.min((home ? saved.width : size.width), area.width)
  const height = Math.min((home ? saved.height : size.height), area.height)
  if (home) return { x: saved.x, y: saved.y, width, height }
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height }
}

export function parseBounds(text: string): (Rect & { maximized: boolean }) | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    const n = (k: string): number => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? v[k] : NaN)
    const r = { x: n('x'), y: n('y'), width: n('width'), height: n('height'), maximized: v.maximized === true }
    return [r.x, r.y, r.width, r.height].some(Number.isNaN) ? null : r
  } catch { return null }
}

/**
 * A window that was left maximised comes back that way the first time it is shown, however late that
 * is (a start in the tray). Answers whether that is still to happen, so saving meanwhile keeps it.
 */
export function restoreMaximized(win: { once(event: 'show', listener: () => void): unknown; maximize(): void }, wanted: boolean): () => boolean {
  let pending = wanted
  win.once('show', () => {
    if (!pending) return
    pending = false
    win.maximize()
  })
  return () => pending
}
