import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs'
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import { visible } from '@shared/recipes'
import { FileProblem, type FileText, type Limits } from './types'

// the page that runs this is a process of its own, so the library needs no worker, which it would look for by address
Object.assign(globalThis, { pdfjsWorker: worker })

/** The words of a PDF, page by page. Nothing in it runs, is drawn or is fetched. */
export async function pdfText(data: Uint8Array<ArrayBuffer>, limits: Limits): Promise<FileText> {
  const task = getDocument({
    data, verbosity: VerbosityLevel.ERRORS, enableXfa: false, disableFontFace: true, useSystemFonts: false, useWasm: false, useWorkerFetch: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableAutoFetch: true, disableStream: true, disableRange: true,
  })
  try {
    const doc = await task.promise.catch((e: { name?: string }) => { throw new FileProblem(e.name === 'PasswordException' ? 'password' : 'broken') })
    const pages = doc.numPages, out: string[] = []
    let read = 0, blank = 0, length = 0, cut = false, some = false
    for (let n = 1; n <= Math.min(pages, limits.pages) && !cut; n++) {
      // one page that cannot be read does not lose the others
      const { printed, typed } = await words(doc, n).catch(() => ({ printed: '', typed: '' })), empty = !/[\p{L}\p{N}]/u.test(printed)
      if (empty) blank++
      if (!empty || typed) some = true
      const text = [printed, typed && `(filled in on this page)\n${typed}`].filter(Boolean).join('\n\n')
      const part = pages > 1 ? `(page ${n}${empty ? ': no text, perhaps a picture' : ''})\n${text}` : text
      if (length + part.length > limits.chars) cut = true
      out.push(part.slice(0, limits.chars - length))
      length += part.length
      read = n
    }
    if (!some) throw new FileProblem('scanned')
    // told to the model too, so that it does not answer as if it had read the rest
    if (cut || read < pages) out.push(`(the document goes on: only the start was read, up to page ${read} of ${pages})`)
    return { text: out.join('\n\n').trim(), pages, read, blank, cut }
  } finally { await task.destroy().catch(() => undefined) }
}

const tidy = (s: string): string => visible(s).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()

/** What the library says of a form field, which it leaves out of the words of the page. */
interface Field {
  subtype?: string; fieldName?: string; alternativeText?: string; fieldValue?: unknown; hidden?: boolean; password?: boolean
  checkBox?: boolean; radioButton?: boolean; pushButton?: boolean; exportValue?: string; buttonValue?: string | null
  options?: { exportValue: string; displayValue: string }[]
}
/** One field as "name: value", or nothing when it is empty, hidden, a password or a button. */
function filled(f: Field): string {
  if (f.subtype !== 'Widget' || f.hidden || f.password || f.pushButton) return ''
  const name = (f.alternativeText || f.fieldName || '').replace(/\[\d+\]/g, '').trim(), chosen = [f.fieldValue].flat().filter((v): v is string => typeof v === 'string')
  // each circle or box of a group is a field of its own, and only the marked one says so, by its name when it has one
  if (f.checkBox || f.radioButton) { const own = f.checkBox ? f.exportValue : f.buttonValue; return own && own !== 'Off' && chosen[0] === own ? `${name}: ${f.checkBox && /^(?:yes|on|sim|true|\d+)$/i.test(own) ? 'marked' : own}` : '' }
  const value = chosen.map((v) => f.options?.find((o) => o.exportValue === v)?.displayValue ?? v).join(', ').trim()
  return value && (name ? `${name}: ${value}` : value)
}

async function words(doc: Awaited<ReturnType<typeof getDocument>['promise']>, n: number): Promise<{ printed: string; typed: string }> {
  const page = await doc.getPage(n)
  try {
    const { items } = await page.getTextContent({ includeMarkedContent: false })
    // a form that cannot be read does not lose what is printed around it
    const fields = await page.getAnnotations().catch(() => []) as Field[]
    return { printed: tidy(items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('')), typed: tidy([...new Set(fields.map(filled))].filter(Boolean).join('\n')) }
  } finally { page.cleanup() }
}
