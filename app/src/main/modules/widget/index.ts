import { screen, type BrowserWindow } from 'electron'
import { fitBounds } from '../../core/bounds'
import { floating, over, put, veiled } from '../../core/floating'
import { loadPage, quiet, tellOnly } from '../../core/window'
import type { WidgetLook } from '@shared/contracts/widget'
import { barKeyboard, beside, inside, PANEL, typingTop, unveil, widgetModule, type WidgetPorts } from './widget'

const SIZE = { width: 392, height: 56 }
const ICON = { width: 44, height: 72 }
const TYPING_HEIGHT = 104

function electronPorts(): WidgetPorts {
  let win: BrowserWindow | null = null
  /** made with the icon and kept hidden, so that it opens at once */
  let panel: { win: BrowserWindow; ready: boolean; wanted: boolean; seen: boolean } | null = null
  const veil = unveil()
  let writing = false
  let grewUp = false
  const keyboard = { bar: barKeyboard(quiet), panel: barKeyboard(quiet) }
  let look: WidgetLook = 'icon'
  let protect = true
  let held: { x: number; y: number } | null = null
  let hears: (channel: string) => boolean = () => false
  let tell: (look: WidgetLook, p: { x: number; y: number }) => void = () => {}
  const here = () => { const [x, y] = win!.getPosition(); return { x: x!, y: y! } }
  const screens = () => screen.getAllDisplays().map((d) => d.workArea)
  const dropPanel = () => { veil.stop(); panel?.win.destroy(); panel = null }
  const place = () => { if (win && panel) put(panel.win, beside({ ...here(), ...ICON }, PANEL, screens())) }
  const show = () => {
    const made = panel!
    const again = made.seen
    const drawn = () => made.win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(0))))')
    veil.show(veiled(made.win), drawn, () => {
      // a new window has nothing old to show; one that was seen before still has it, so another takes its place
      if (!again) return veiled(made.win).setOpacity(1)
      dropPanel()
      prepare()
      place()
      panel!.wanted = true
      if (writing) keyboard.panel(panel!.win, true)
    })
    made.seen = true
  }
  const prepare = () => {
    if (panel) return
    const made = { win: floating({ x: 0, y: 0, ...PANEL }, protect), ready: false, wanted: false, seen: false }
    panel = made
    tellOnly(made.win, (channel) => hears(channel))
    made.win.once('ready-to-show', () => { made.ready = true; if (made.wanted && panel === made) show() })
    made.win.on('closed', () => { if (panel === made) panel = null })
    loadPage(made.win, '/widget-panel')
  }
  // a screen was unplugged, or its scale changed: nothing stays where nobody can reach it
  const settle = () => {
    if (!win || held) return
    const size = look === 'icon' ? ICON : { width: win.getBounds().width, height: win.getBounds().height }
    put(win, inside({ ...here(), ...size }, screens()))
    if (panel?.wanted) place()
  }
  screen.on('display-removed', settle)
  screen.on('display-metrics-changed', settle)
  return {
    open({ look: next, position, iconPosition, hidden, moved, panelHears }) {
      tell = moved
      hears = panelHears
      protect = hidden
      if (win && next === look) return
      look = next
      const home = screen.getPrimaryDisplay().workArea
      const saved = position ? { ...position, ...SIZE } : null
      const areas = screens()
      const spot = saved && areas.some((a) => saved.x >= a.x - 20 && saved.x <= a.x + a.width - 100 && saved.y >= a.y - 12 && saved.y <= a.y + a.height - 30)
        ? saved : { x: home.x + home.width - SIZE.width - 24, y: home.y + home.height - SIZE.height - 24, ...SIZE }
      const icon = inside({ ...(iconPosition ?? { x: home.x + home.width - ICON.width - 8, y: home.y + (home.height - ICON.height) / 2 }), ...ICON }, areas)
      const bounds = next === 'icon' ? icon : fitBounds(spot, areas, home, SIZE)
      held = null
      grewUp = false
      if (next === 'bar') dropPanel()
      if (win) {
        put(win, bounds)
        if (next === 'icon') prepare()
        return
      }
      const created = floating(bounds, hidden)
      win = created
      tellOnly(created, (channel) => /^(app|widget):/.test(channel) || channel === 'recording:levels')
      created.once('ready-to-show', () => {
        created.showInactive()
        // after it, so that it does not make the icon wait
        if (win === created && look === 'icon') prepare()
      })
      created.on('moved', () => { if (win === created && !held) tell(look, here()) })
      created.on('closed', () => { if (win === created) win = null })
      loadPage(created, '/widget')
    },
    panel(on) {
      if (!on) {
        if (!panel) return
        veil.stop()
        panel.wanted = false
        panel.win.hide()
        return
      }
      if (!win) return
      prepare()
      place()
      panel!.wanted = true
      if (panel!.ready) show()
    },
    close() { dropPanel(); win?.destroy(); win = null },
    typing(on) {
      writing = on
      if (look === 'icon') { if (panel) keyboard.panel(panel.win, on); return }
      const bar = win
      if (!bar) return
      const [x, y] = bar.getPosition()
      const height = on ? TYPING_HEIGHT : SIZE.height
      const area = screen.getDisplayNearestPoint({ x: x!, y: y! }).workArea
      const at = typingTop(y!, bar.getSize()[1]!, height, area.y + area.height, grewUp)
      grewUp = at.grewUp
      put(bar, { x: x!, y: at.top, width: SIZE.width, height })
      keyboard.bar(bar, on)
    },
    protect(on) { protect = on; win?.setContentProtection(on); panel?.win.setContentProtection(on) },
    drag({ dx, dy, done }) {
      if (!win) return
      held ??= here()
      // on a screen with a scale such as 125%, a size read back and set again grows a little every time
      const to = { x: held.x + dx, y: held.y + dy, ...(look === 'icon' ? ICON : SIZE) }
      win.setBounds(done ? inside(to, screens()) : to)
      if (done) { held = null; tell(look, here()) }
    },
    pointed: () => (over(win) ? 'icon' : over(panel?.win ?? null) ? 'panel' : null),
  }
}

export default widgetModule(electronPorts)
