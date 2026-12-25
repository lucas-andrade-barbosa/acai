import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, session, type Session } from 'electron'
import { escapeHtml } from '@shared/html'
import type { Image } from './pictures'
import type { Lang } from './words'

const STYLE = `
@page { margin: 18mm 18mm 20mm }
* { box-sizing: border-box }
body { font: 11pt/1.5 'Segoe UI', system-ui, sans-serif; color: #1d1b20; margin: 0; overflow-wrap: anywhere }
h1, h2, h3, h4, h5 { line-height: 1.3; margin: 1.2em 0 .4em; break-after: avoid } body > h1:first-child { margin-top: 0 }
h1 { font-size: 20pt } h2 { font-size: 15pt } h3 { font-size: 12.5pt } h4, h5 { font-size: 11pt }
p { margin: 0 0 .5em } li > p { margin: 0 0 .15em } ul, ol { margin: 0 0 .6em; padding-left: 1.6em }
blockquote { margin: 0 0 .6em; padding-left: 1em; border-left: 3px solid #cfcad6; color: #55505c }
pre { background: #f4f2f6; border-radius: 4px; padding: .7em; white-space: pre-wrap } code { font-family: Consolas, monospace; font-size: 10pt }
table { border-collapse: collapse; width: 100%; margin: 0 0 .8em } th, td { border: 1px solid #cfcad6; padding: 4px 8px; text-align: left; vertical-align: top } th { background: #f4f2f6 } td p, th p { margin: 0 }
tr, img { break-inside: avoid } img { max-width: 100%; max-height: 220mm; object-fit: contain; object-position: left } mark { background: #fde58a; color: inherit } a { color: #5b2a86 } hr { border: 0; border-top: 1px solid #cfcad6; margin: 1.2em 0 }`

/** The pages being printed, by their address. They have the text of notes, so they are kept in memory and never written to a file. */
const pages = new Map<string, string>()
/** A session of its own, kept in memory too. It answers the app's own scheme, which here gives these pages and no file of a note. */
function pageSession(): Session {
  const s = session.fromPartition('page', { cache: false })
  if (!s.protocol.isProtocolHandled('acai-file')) s.protocol.handle('acai-file', ({ url }) => {
    const html = pages.get(url)
    return html === undefined ? new Response(null, { status: 404 }) : new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
  })
  return s
}

/** Loads a finished page in a hidden window that runs no scripts and reaches no network, and hands it over. */
async function withPage<T>(o: { title: string; lang: Lang; html: string }, use: (win: BrowserWindow) => Promise<T>): Promise<T> {
  const url = `acai-file://page/${randomUUID()}`
  const win = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { session: pageSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } })
  try {
    pages.set(url, `<!doctype html><html lang="${o.lang}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeHtml(o.title)}</title><style>${STYLE}</style></head><body>${o.html}</body></html>`)
    await win.loadURL(url)
    return await use(win)
  } finally {
    pages.delete(url)
    if (!win.isDestroyed()) win.destroy()
  }
}
// American printers use Letter
const paper = (): 'A4' | 'Letter' => (/-(US|CA|MX)$/i.test(app.getSystemLocale()) ? 'Letter' : 'A4')

export const toPdf = (page: { title: string; lang: Lang; html: string }): Promise<Buffer> => withPage(page, (win) => win.webContents.printToPDF({
  pageSize: paper(), printBackground: true, preferCSSPageSize: false, displayHeaderFooter: true, headerTemplate: '<span></span>', generateDocumentOutline: true, generateTaggedPDF: true,
  footerTemplate: '<div style="width:100%;font-size:8px;color:#777;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
}))
/** False when the person closes the print window without printing. */
export const toPrinter = (page: { title: string; lang: Lang; html: string }): Promise<boolean> => withPage(page, (win) => new Promise((resolve, reject) => {
  win.webContents.print({ pageSize: paper(), printBackground: true }, (printed, why) => { if (printed || /cancel/i.test(why)) resolve(printed); else reject(new Error(why)) })
}))

/** Draws a picture again with Chromium, which reads every kind the app accepts, in a hidden window that reaches no network. */
export async function redraw(image: Image): Promise<Image | null> {
  const type = image.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  const win = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  try {
    await win.loadURL('about:blank')
    const url = await win.webContents.executeJavaScript(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(image.data.toString('base64'))}), (c) => c.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: ${JSON.stringify(image.mime)} }), { imageOrientation: 'from-image' })
      const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height })
      canvas.getContext('2d').drawImage(bitmap, 0, 0)
      return canvas.toDataURL('${type}', 0.92)
    })()`) as string
    return url.startsWith(`data:${type};base64,`) ? { data: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), mime: type } : null
  } finally { if (!win.isDestroyed()) win.destroy() }
}
