import { visible } from '@shared/recipes'
import { FileProblem, type FileText, type Limits } from './types'

/** The words of a Word document: paragraphs, headings, lists, tables and the notes at the foot. Pictures, comments, and text that was deleted or hidden stay out. */
export async function docxText(data: Uint8Array<ArrayBuffer>, limits: Limits): Promise<FileText> {
  const parts = entries(data)
  const read = async (name: string): Promise<string | null> => { const e = parts.get(name); return e ? unpack(data, e, limits.unpacked) : null }
  const start = /<Relationship\b[^<>]*\/officeDocument"[^<>]*>/.exec(await read('_rels/.rels') ?? '')?.[0]
  const name = (start && /\bTarget="\/?([^"]+)"/.exec(start)?.[1]) || 'word/document.xml'
  const main = await read(name)
  if (main === null) throw new FileProblem('broken')
  const folder = name.slice(0, name.lastIndexOf('/') + 1), links = await read(`${folder}_rels/${name.slice(folder.length)}.rels`) ?? ''
  /** another part, where the document says it is */
  const part = (kind: string): Promise<string | null> => {
    const link = new RegExp(`<Relationship\\b[^<>]*/${kind}"[^<>]*>`).exec(links)?.[0], target = (link && /\bTarget="([^"]+)"/.exec(link)?.[1]) || `${kind}.xml`
    return read(target.startsWith('/') ? target.slice(1) : folder + target)
  }
  const styles = hiding(await part('styles') ?? '')
  const out = [paragraphs(main, styles)]
  for (const notes of ['footnotes', 'endnotes']) { const xml = await part(notes); if (xml) out.push(paragraphs(xml, styles)) }
  const text = visible(out.map((t) => t.trim()).filter(Boolean).join('\n\n')).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
  if (!/[\p{L}\p{N}]/u.test(text)) throw new FileProblem('scanned')
  const cut = text.length > limits.chars
  return { text: cut ? `${text.slice(0, limits.chars)}\n\n(the document goes on: only the start was read)` : text, pages: null, read: null, blank: 0, cut }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plain = (s: string): string => s.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w{2,4}));/gi, (all, hex?: string, dec?: string, name?: string) => {
  if (name) return ENTITIES[name] ?? all
  const code = hex ? parseInt(hex, 16) : Number(dec)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
})
/** what the current text says in another way, or no longer says */
const SKIPPED = new Set(['Fallback', 'moveFrom', 'del', 'rPrChange', 'pPrChange'])
const TAGS = /<(\/?)(?:[\w.-]+:)?([\w.-]+)([^<>]*)>|([^<]+)/g
const val = (rest: string): string => /\bval="([^"]*)"/.exec(rest)?.[1] ?? ''
/** `vanish` is on unless it says it is off */
const on = (rest: string): boolean => !/^(?:0|false|off)$/.test(val(rest))

/** Which styles hide their text. `all`: the document hides whatever does not say otherwise; `usual`: the paragraphs with no style of their own. */
export interface Hiding { all: boolean; usual: boolean; styles: Set<string> }
export function hiding(xml: string): Hiding {
  const found = new Map<string, { based: string; vanish: boolean | null }>()
  let now: { based: string; vanish: boolean | null } | undefined, usual = '', skipped = 0, all = false, defaults = false
  for (const [, closing, name = '', rest = ''] of xml.matchAll(TAGS)) {
    const end = closing === '/'
    if (name === 'rPrChange') { if (!rest.endsWith('/')) skipped = Math.max(0, skipped + (end ? -1 : 1)) }
    else if (skipped) continue
    else if (name === 'docDefaults') defaults = !end && !rest.endsWith('/')
    else if (name === 'style') {
      const id = /\bstyleId="([^"]*)"/.exec(rest)?.[1]
      now = undefined
      if (end || !id) continue
      found.set(id, now = { based: '', vanish: null })
      if (/\btype="paragraph"/.test(rest) && /\bdefault="(?:1|true|on)"/.test(rest)) usual = id
    } else if (name === 'basedOn' && now) now.based = val(rest)
    else if (name === 'vanish' && !end) { if (now) now.vanish = on(rest); else if (defaults) all = on(rest) }
  }
  const styles = new Set<string>()
  for (const id of found.keys()) {
    // what a style does not say comes from the one it is based on; a chain in a circle ends too
    let s = found.get(id)
    for (let i = 0; s && s.vanish === null && i < 20; i++) s = found.get(s.based)
    if (s?.vanish) styles.add(id)
  }
  return { all, usual: styles.has(usual), styles }
}

/** Goes through the XML once, tag by tag. Tags are told by their name without the prefix, and nothing the file declares is followed. */
export function paragraphs(xml: string, hides: Hiding = { all: false, usual: false, styles: new Set() }): string {
  const body: string[] = []
  // where lines go: the page, or the cell of a table being read
  const sinks = [body], rows: string[][] = [], open: { text: string; mark: string; hidden: boolean }[] = [], runs: { text: string; styled: boolean; /** said by the run itself */ hidden: boolean | null }[] = []
  let skipped = 0, inText = false, ofParagraph = false
  // a style of letters inside a style of paragraphs that hides too shows them again, as in Word
  const gone = (run: (typeof runs)[number]): boolean => run.hidden ?? (hides.all || run.styled !== (open.at(-1)?.hidden ?? false))
  const put = (s: string): void => { const run = runs.at(-1); if (run) run.text += s; else if (open.length) open.at(-1)!.text += s }
  for (const m of xml.matchAll(TAGS)) {
    const [, closing, name = '', rest = '', words] = m
    if (words !== undefined) { if (inText && !skipped) put(plain(words)); continue }
    const end = closing === '/', alone = !end && rest.endsWith('/')
    if (SKIPPED.has(name)) { if (!alone) skipped = Math.max(0, skipped + (end ? -1 : 1)); continue }
    if (skipped) continue
    if (name === 't') inText = !end && !alone
    else if (name === 'r') { if (!end) { if (!alone) runs.push({ text: '', styled: false, hidden: null }) } else { const run = runs.pop(); if (run && !gone(run)) put(run.text) } }
    else if (name === 'p') {
      if (alone) sinks.at(-1)!.push('')
      else if (!end) open.push({ text: '', mark: '', hidden: hides.usual })
      else { const p = open.pop()
        // the words of a text box are with the run that holds it
        if (runs.length) put('\n')
        else if (p) sinks.at(-1)!.push(p.text.trim() ? p.mark + p.text : '')
      }
    } else if (name === 'tr') { if (!end) { if (!alone) rows.push([]) } else { const row = rows.pop(); if (row) sinks.at(-1)!.push(row.join(' | ')) } }
    else if (name === 'tc') { if (!end) { if (!alone) sinks.push([]) } else if (sinks.length > 1) { const cell = sinks.pop()!; rows.at(-1)?.push(cell.filter(Boolean).join(' ')) } }
    else if (name === 'tbl' && end) sinks.at(-1)!.push('')
    // what the paragraph says is about itself, also when it is in a text box inside a run
    else if (name === 'pPr') ofParagraph = !end && !alone
    else if (ofParagraph) {
      const p = open.at(-1)
      if (!p || end) continue
      if (name === 'pStyle') { const id = val(rest), level = /^(?:heading|t.{0,3}tulo)\s?([1-6])$/i.exec(id)?.[1]; p.hidden = hides.styles.has(id); if (level) p.mark = `${'#'.repeat(Number(level))} ` }
      else if (name === 'numPr' && !p.mark) p.mark = '- '
    } else if (runs.length && !end) {
      const run = runs.at(-1)!
      if (name === 'vanish') run.hidden = on(rest)
      else if (name === 'rStyle') run.styled = hides.styles.has(val(rest))
      else if (name === 'tab') put('\t')
      else if (name === 'br' || name === 'cr') put('\n')
      else if (name === 'noBreakHyphen') put('-')
    }
  }
  return body.join('\n')
}

interface Entry { at: number; packed: number; method: number; secret: boolean }
/** The parts of the ZIP archive that a Word file is, from the list at its end. */
function entries(data: Uint8Array): Map<string, Entry> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), out = new Map<string, Entry>(), names = new TextDecoder()
  try {
    let end = data.length - 22
    const last = Math.max(0, end - 65_535)
    while (end >= last && view.getUint32(end, true) !== 0x06054b50) end--
    if (end < last) throw new FileProblem('broken')
    const count = view.getUint16(end + 10, true)
    for (let i = 0, p = view.getUint32(end + 16, true); i < count; i++) {
      if (view.getUint32(p, true) !== 0x02014b50) throw new FileProblem('broken')
      const name = view.getUint16(p + 28, true)
      out.set(names.decode(data.subarray(p + 46, p + 46 + name)), { at: view.getUint32(p + 42, true), packed: view.getUint32(p + 20, true), method: view.getUint16(p + 10, true), secret: !!(view.getUint16(p + 8, true) & 1) })
      p += 46 + name + view.getUint16(p + 30, true) + view.getUint16(p + 32, true)
    }
    return out
  } catch { throw new FileProblem('broken') }
}
/** One part as text. What it says about its own size is not believed: unpacking stops at `most`. */
async function unpack(data: Uint8Array<ArrayBuffer>, e: Entry, most: number): Promise<string> {
  if (e.secret) throw new FileProblem('password')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  try {
    if (view.getUint32(e.at, true) !== 0x04034b50 || (e.method !== 0 && e.method !== 8)) throw new FileProblem('broken')
    const from = e.at + 30 + view.getUint16(e.at + 26, true) + view.getUint16(e.at + 28, true)
    const packed = new Blob([data.subarray(from, from + e.packed)]).stream()
    const reader = (e.method === 8 ? packed.pipeThrough(new DecompressionStream('deflate-raw')) : packed).getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > most) { void reader.cancel().catch(() => undefined); throw new FileProblem('broken') }
      chunks.push(value)
    }
    const whole = new Uint8Array(size)
    let at = 0
    for (const c of chunks) { whole.set(c, at); at += c.length }
    return new TextDecoder(whole[0] === 0xff && whole[1] === 0xfe ? 'utf-16le' : whole[0] === 0xfe && whole[1] === 0xff ? 'utf-16be' : 'utf-8').decode(whole)
  } catch { throw new FileProblem('broken') }
}
