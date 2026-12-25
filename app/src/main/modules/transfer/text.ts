/** Reading text that other programs wrote: encodings, dates, front matter and Markdown quirks. */
import type { DateOrder } from '@shared/contracts/transfer'

/** UTF-8 or UTF-16 by their marks; otherwise UTF-8 if it is valid, else Windows-1252 (spreadsheets saved in Brazil). */
export function decodeText(data: Buffer): string {
  let text: string
  if (data[0] === 0xff && data[1] === 0xfe) text = new TextDecoder('utf-16le').decode(data)
  else if (data[0] === 0xfe && data[1] === 0xff) text = new TextDecoder('utf-16be').decode(data)
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { text = new TextDecoder('windows-1252').decode(data) }
  }
  // one kind of line break: the Markdown reader in shared/ only knows "\n"
  return text.replace(/^\uFEFF/, '').replace(/\r\n?|\u2028|\u2029/g, '\n')
}

export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim()

// ---- dates

const MONTHS: string[][] = [
  ['january', 'janeiro', 'jan'], ['february', 'fevereiro', 'feb', 'fev'], ['march', 'marco', 'mar'], ['april', 'abril', 'apr', 'abr'],
  ['may', 'maio', 'mai'], ['june', 'junho', 'jun'], ['july', 'julho', 'jul'], ['august', 'agosto', 'aug', 'ago'],
  ['september', 'setembro', 'sep', 'sept', 'set'], ['october', 'outubro', 'oct', 'out'], ['november', 'novembro', 'nov'], ['december', 'dezembro', 'dec', 'dez'],
]
const month = (word: string): number => MONTHS.findIndex((names) => names.includes(fold(word))) + 1

const TIME = /(?:^|[^\d:])(\d{1,2})(?::|h)(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap])?(?:\.?\s?m\b\.?)?/i
const SLASHED = /^\D{0,12}?(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/

function local(y: number, m: number, d: number, rest: string): number | null {
  const t = TIME.exec(rest)
  let h = t ? Number(t[1]) : 0
  const min = t ? Number(t[2]) : 0, s = t?.[3] ? Number(t[3]) : 0
  if (t?.[4] && h <= 12) h = (h % 12) + (t[4].toLowerCase() === 'p' ? 12 : 0)
  if (y < 1970 || y > 2100 || h > 23 || min > 59 || s > 59) return null
  const date = new Date(y, m - 1, d, h, min, s)
  return date.getMonth() === m - 1 && date.getDate() === d ? date.getTime() : null
}

/** Dates as people and programs write them, in local time unless a zone is given. */
export function parseDate(value: string, order: DateOrder = 'dmy'): number | null {
  const v = value.trim()
  if (!v || v.length > 80) return null
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})$/i.test(v)) {
    const t = Date.parse(v.replace(' ', 'T').replace(/\s+/g, ''))
    return Number.isNaN(t) ? null : t
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(v)
  if (m) return local(Number(m[1]), Number(m[2]), Number(m[3]), v.slice(m[0].length))
  m = SLASHED.exec(v)
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3])
    return local(year, order === 'dmy' ? b : a, order === 'dmy' ? a : b, v.slice(m[0].length))
  }
  // "5 de janeiro de 2026", "5 Jan 2026"
  m = /(\d{1,2})(?:º|st|nd|rd|th)?\.?(?: de)? (\p{L}{3,10})\.?,?(?: de)? (\d{4})/u.exec(v)
  if (m && month(m[2]!)) return local(Number(m[3]), month(m[2]!), Number(m[1]), v.slice(m.index + m[0].length))
  // "January 5, 2026 3:00 PM"
  m = /(\p{L}{3,10})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/u.exec(v)
  if (m && month(m[1]!)) return local(Number(m[3]), month(m[1]!), Number(m[2]), v.slice(m.index + m[0].length))
  return null
}

/** Which way round a column of slashed dates is written; null when it has none. */
export function dateOrderOf(values: string[]): DateOrder | null {
  let seen = false
  for (const v of values) {
    const m = SLASHED.exec(v.trim())
    if (!m) continue
    seen = true
    if (Number(m[1]) > 12) return 'dmy'
    if (Number(m[2]) > 12) return 'mdy'
  }
  return seen ? 'dmy' : null
}

/** "2026-01-05 14h30 Daily" or "GMT20260105-143000_Recording" carry their own date. */
export function dateFromName(name: string): { at: number; rest: string } | null {
  const iso = /(\d{4})[-_.](\d{2})[-_.](\d{2})(?:(?:[ T_]| at | às )(\d{2})[h.:-]?(\d{2})(?:[.:m-]?\d{2}s?)?)?/i.exec(name)
  const compact = iso ? null : /(?<!\d)(20\d{2})(\d{2})(\d{2})(?:[-_T ]?(\d{2})(\d{2})\d{0,2})?(?!\d)/.exec(name)
  const m = iso ?? compact
  if (!m) return null
  const at = local(Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? `${m[4]}:${m[5]}` : '')
  if (at === null) return null
  const rest = (name.slice(0, m.index) + name.slice(m.index + m[0].length)).replace(/^[\s\-\u2013_.,()]+|[\s\-\u2013_.,(]+$/g, '')
  return { at, rest }
}

// ---- front matter (the small part of YAML that note programs write)

export type Front = Record<string, string | string[]>
export function splitFrontMatter(text: string): { data: Front; body: string } {
  const m = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text)
  if (!m) return { data: {}, body: text }
  const data: Front = {}
  const lines = m[1]!.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([^\s:#-][^:]*):[ \t]*(.*)$/.exec(lines[i]!)
    if (!kv) continue
    const key = fold(kv[1]!)
    const value = kv[2]!.trim()
    if (value.startsWith('[') && value.endsWith(']')) data[key] = splitList(value.slice(1, -1)).map(scalar).filter(Boolean)
    else if (value === '' || value === '|' || value === '>' || value === '|-' || value === '>-') {
      const list: string[] = [], block: string[] = []
      for (; i + 1 < lines.length && /^(\s+\S|-(\s|$)|\s*$)/.test(lines[i + 1]!); i++) {
        const item = /^\s*-\s+(.*)$/.exec(lines[i + 1]!)
        if (item && value === '') list.push(scalar(item[1]!.trim()))
        else block.push(lines[i + 1]!.trim())
      }
      data[key] = list.length ? list : value === '' ? '' : block.join(value.startsWith('|') ? '\n' : ' ').trim()
    } else data[key] = scalar(value)
  }
  return { data, body: text.slice(m[0].length) }
}
function splitList(s: string): string[] {
  const out: string[] = []
  let item = '', quote = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (quote) { item += c; if (c === '\\' && quote === '"') item += s[++i] ?? ''; else if (c === quote) quote = '' }
    else if (c === '"' || c === "'") { quote = c; item += c }
    else if (c === ',') { out.push(item.trim()); item = '' }
    else item += c
  }
  out.push(item.trim())
  return out.filter(Boolean)
}
function scalar(v: string): string {
  if (v.startsWith('"') && v.endsWith('"') && v.length > 1) { try { return String(JSON.parse(v)) } catch { return v.slice(1, -1) } }
  if (v.startsWith("'") && v.endsWith("'") && v.length > 1) return v.slice(1, -1).replace(/''/g, "'")
  return /^(null|~)$/i.test(v) ? '' : v.replace(/\s+#.*$/, '')
}
/** the first of these keys that has something */
export function frontValue(data: Front, ...keys: string[]): string {
  for (const k of keys) { const v = data[k]; const s = Array.isArray(v) ? v.join(', ') : v; if (s?.trim()) return s.trim() }
  return ''
}
export function frontList(data: Front, ...keys: string[]): string[] {
  for (const k of keys) {
    const v = data[k]
    const list = (Array.isArray(v) ? v : (v ?? '').split(/[,;\n]/)).map((s) => s.trim()).filter(Boolean)
    if (list.length) return list
  }
  return []
}

// ---- Markdown

const ROW = /^\s*\|.*\|\s*$/
// classes that stop at the next bracket keep these linear on text full of unclosed ones
const unwiki = (s: string): string => s
  .replace(/!\[\[[^\][]*\]\]/g, '')
  .replace(/\[\[([^\][|]+)\|([^\][]+)\]\]/g, '$2')
  .replace(/\[\[([^\][]+)\]\]/g, '$1')
  .replace(/(?<!\\)!\[([^\][]*)\]\([^)]{0,2000}\)/g, '$1')

/**
 * Removes what the note editor cannot show (embeds, comments, wiki brackets) and keeps table rows on their own lines.
 * Code, in blocks or between backticks, is left exactly as written. `tables` keeps them as tables, for files this app wrote.
 */
export function tidyMarkdown(md: string, o: { tables?: boolean } = {}): string {
  // a comment that is never closed is just text; without this it would swallow the rest of the note
  const lastClose = md.lastIndexOf('-->')
  let fence = '', comment = false, at = 0
  const out: string[] = []
  for (const line of md.split('\n')) {
    const start = at
    at += line.length + 1
    const run = comment ? null : /^\s*(`{3,})/.exec(line)?.[1]
    // a block of code ends at a run of backticks as long as the one that opened it
    if (run && (!fence || run.length >= fence.length)) { fence = fence ? '' : run; out.push(line); continue }
    if (fence) { out.push(line); continue }
    if (!o.tables && !comment && /^\s*\|?[\s:|-]*-{3,}[\s:|-]*\|[\s:|-]*$/.test(line)) continue
    // an escaped backtick or bracket is just a character
    const marks = /(?<!(?<!\\)(?:\\\\)*\\)(?:`+|<!--)/g
    let kept = '', from = 0, removed = false
    const until = (end: number): void => { kept += unwiki(line.slice(from, end)) }
    while (from < line.length) {
      if (comment) {
        removed = true
        const end = line.indexOf('-->', from)
        if (end < 0) break
        comment = false
        from = end + 3
        continue
      }
      marks.lastIndex = from
      let mark = marks.exec(line)
      // an opening with no closing anywhere after it is not a comment
      while (mark && mark[0] === '<!--' && lastClose < start + mark.index + 4) mark = marks.exec(line)
      if (!mark) { until(line.length); break }
      if (mark[0].startsWith('`')) {
        // code ends at a run of as many backticks as opened it
        const close = new RegExp(`(?<!\`)\`{${mark[0].length}}(?!\`)`, 'g')
        close.lastIndex = mark.index + mark[0].length
        const found = close.exec(line)
        const end = found ? found.index + found[0].length : line.length
        until(mark.index)
        kept += line.slice(mark.index, end)
        from = end
      } else {
        until(mark.index)
        comment = true
        from = mark.index + 4
      }
    }
    // a line that held only a comment goes with it
    if (removed || comment) { if (!kept.trim()) continue }
    if (o.tables || !ROW.test(kept)) out.push(kept)
    else out.push('', kept.trim(), '')
  }
  return out.join('\n')
}

/** Plain text: every line stays a line, where Markdown would join neighbours into one paragraph. */
export function keepLines(text: string): string {
  const list = /^\s*([-*+]|\d+[.)])\s+/
  const out: string[] = []
  for (const line of text.split('\n')) {
    const previous = out.at(-1)
    if (line.trim() && previous?.trim() && !(list.test(line) && list.test(previous))) out.push('')
    out.push(line)
  }
  return out.join('\n')
}

// ---- names

/** Some programs append a long id to the names they export: "Weekly 4f1c…(32 hex)". */
export const withoutIdSuffix = (name: string): string => name.replace(/[ _-]+[0-9a-f]{32}$/i, '') || name
