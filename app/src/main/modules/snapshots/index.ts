import { app, BrowserWindow, desktopCapturer, nativeImage, screen } from 'electron'
import { veiled } from '../../core/floating'
import { snapshotsModule, type ScreenPort, type Shot } from './snapshots'

/** the screen has to be drawn once more without the app's windows */
const REDRAW_MS = 250
/**
 * Seen through instead of hidden: nothing moves, the keyboard stays where it is, and no other part of the app thinks the person left.
 * Also the windows that are hidden now or made meanwhile, as a notice or the recording bar may come up at any moment.
 */
async function away(): Promise<() => void> {
  const before = new Map<BrowserWindow, number>()
  const clear = (w: BrowserWindow): void => { if (before.has(w) || w.isDestroyed()) return; before.set(w, w.getOpacity()); veiled(w).setOpacity(0) }
  const made = (_e: unknown, w: BrowserWindow): void => clear(w)
  const back = (): void => {
    app.off('browser-window-created', made)
    // one that cannot be put back does not keep the others away
    for (const [w, opacity] of before) try { if (!w.isDestroyed()) veiled(w).setOpacity(opacity) } catch { /* it is closing */ }
  }
  app.on('browser-window-created', made)
  try {
    BrowserWindow.getAllWindows().forEach(clear)
    await new Promise((done) => setTimeout(done, REDRAW_MS))
  } catch (e) { back(); throw e }
  return back
}

const real: ScreenPort = {
  away,
  async shots(types, thumbnailSize) {
    // the app's own windows would only hide what the person wants to show
    const own = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()))
    return (await desktopCapturer.getSources({ types, thumbnailSize })).filter((s) => !own.has(s.id)).map((s) => ({ id: s.id, name: s.name, picture: s.thumbnail }))
  },
  largest() {
    const sizes = screen.getAllDisplays().map((d) => ({ width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) }))
    return { width: Math.max(...sizes.map((s) => s.width)), height: Math.max(...sizes.map((s) => s.height)) }
  },
}

/** Invented screens: the demo and the tests never look at the real one. */
function pretended(name: string, id: string, size: { width: number; height: number }, tone: [number, number, number]): Shot {
  const width = Math.min(size.width, 1280), height = Math.round(width * 9 / 16), pixels = Buffer.alloc(width * height * 4, 255)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const bar = y < height / 10, box = x > width / 8 && x < width * 7 / 8 && y > height / 4 && y < height * 3 / 4
    const [b, g, r] = bar ? tone : box ? [255, 255, 255] : tone.map((c) => 200 + c / 5)
    const at = (y * width + x) * 4
    pixels[at] = b!; pixels[at + 1] = g!; pixels[at + 2] = r!
  }
  return { id, name, picture: nativeImage.createFromBitmap(pixels, { width, height }) }
}
const demo: ScreenPort = {
  away,
  shots: async (kinds, size) => [pretended('Tela 1', 'screen:0:0', size, [152, 63, 122]), pretended('Proposta do novo site', 'window:1:0', size, [152, 109, 63]), pretended('Orçamento', 'window:2:0', size, [115, 152, 63])]
    .filter((s) => kinds.some((k) => s.id.startsWith(`${k}:`))),
  largest: () => ({ width: 1280, height: 720 }),
}

export default snapshotsModule(({ fake }) => fake ? demo : real)
