import type { Doc, DocNode } from './types'

/** Plain text of a rich document, one line per block, for search and prompts. */
export function docText(doc: Doc | null | undefined): string {
  if (!doc) return ''
  const lines: string[] = []
  const inline = (n: DocNode): string => n.type === 'text' ? n.text ?? '' : n.type === 'hardBreak' ? '\n' : (n.content ?? []).map(inline).join('')
  const walk = (n: DocNode): void => {
    const isBlock = (n.content ?? []).some((c) => c.type === 'text' || c.type === 'hardBreak')
    if (isBlock) lines.push(inline(n)); else n.content?.forEach(walk)
  }
  doc.content?.forEach(walk)
  return lines.join('\n')
}

/** The narrowest an image can be made. */
export const NARROWEST = 16
/** A width a person gave to an image, in pixels, or nothing: the image has its own size. */
export const imageWidth = (v: unknown): number | null => { const n = Math.round(Number(v)); return n >= NARROWEST && n <= 4000 ? n : null }

const MARKS: Record<string, [string, string]> = { bold: ['**', '**'], italic: ['*', '*'], strike: ['~~', '~~'], code: ['`', '`'], highlight: ['==', '=='] }
/** What goes inside the other marks: nothing is read as Markdown in code, and highlight is written the same way every time. */
const INSIDE = ['highlight', 'code']

/** Characters of a run of text that would be read as something else. */
function escapeText(text: string): string {
  const out = text
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
    // every bracket, so that nothing reads as a link, a task or a wiki link
    .replace(/[`*[\]]/g, '\\$&')
    // a `_` inside a word, as in snake_case, means nothing
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/!$/, '\\!')
    // where a highlight could start or end
    .replace(/(?<![\p{L}\p{N}=])==|==(?![\p{L}\p{N}=])/gu, '\\=\\=')
    .replace(/<(?=[a-zA-Z/!?]|$)/g, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&')
  return /~[^]*~/.test(out) ? out.replace(/~/g, '\\~') : out
}
/** What would be read as a heading, a list, a quote, a rule or a table because of how a line starts. */
const escapeStarts = (lines: string): string => lines.split('\n').map((l) => l
  .replace(/^(\s*)(#{1,6}(?=\s|$)|>|[-+](?=\s|$|-)|=(?==*\s*$)|[-|:](?=[\s:|-]*$))/, '$1\\$2')
  .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2')).join('\n')

function codeSpan(text: string): string {
  const fence = '`'.repeat(1 + Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length)))
  return fence.length > 1 ? `${fence} ${text} ${fence}` : `\`${text}\``
}

/** Text by the marks Markdown has: pieces that differ only in others, as underline, are one. */
function pieces(nodes: DocNode[]): DocNode[] {
  const out: DocNode[] = []
  for (const n of nodes) {
    if (n.type !== 'text') { out.push(n); continue }
    const marks = (n.marks ?? []).filter((m) => m.type === 'link' || m.type in MARKS), last = out.at(-1)
    if (last?.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(marks)) last.text = `${last.text ?? ''}${n.text ?? ''}`
    else out.push({ type: 'text', text: n.text ?? '', marks })
  }
  return out
}
/** Plain text right beside a highlight, whose signs would then stand inside a word and not be read. */
const touches = (n: DocNode | undefined, edge: RegExp): boolean => n?.type === 'text' && !n.marks?.length && edge.test(n.text ?? '')

function inlineMd(nodes: DocNode[] = [], escape = false): string {
  return pieces(nodes).map((n, k, all) => {
    if (n.type === 'hardBreak') return '  \n'
    if (n.type !== 'text') return inlineMd(n.content, escape)
    // Markdown ignores a mark with a space just inside it, so spaces at the ends go outside
    const text = n.text ?? '', inner = text.trim(), start = text.length - text.trimStart().length
    const before = text.slice(0, start), after = text.slice(start + inner.length)
    if (!inner) return text
    const code = n.marks?.some((m) => m.type === 'code')
    const inWord = (!before && touches(all[k - 1], /[\p{L}\p{N}=]$/u)) || (!after && touches(all[k + 1], /^[\p{L}\p{N}=]/u))
    return before + [...n.marks ?? []].sort((a, b) => INSIDE.indexOf(b.type) - INSIDE.indexOf(a.type)).reduce((t, m) => {
      if (m.type === 'highlight' && inWord && n.marks?.length === 1) return t
      if (m.type === 'link') {
        const href = String(m.attrs?.href ?? '')
        return `[${t}](${escape ? href.replace(/[\s()]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`) : href})`
      }
      if (escape && m.type === 'code') return codeSpan(t)
      const w = MARKS[m.type]
      return w ? w[0] + t + w[1] : t
    }, escape && !code ? escapeText(inner) : inner) + after
  }).join('')
}

function tableMd(table: DocNode, escape: boolean): string {
  const rows = (table.content ?? []).map((r) => (r.content ?? []).map((c) => (c.content ?? []).map((b) => inlineMd(b.type === 'paragraph' ? b.content : [{ type: 'text', text: docText({ type: 'doc', content: [b] }) }], escape)).join('<br>').replace(/(?<!\s)\s*\n/g, '<br>').replace(/\|/g, '\\|')))
  const width = Math.max(1, ...rows.map((r) => r.length))
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`
  return [line(rows[0] ?? []), line(Array<string>(width).fill('---')), ...rows.slice(1).map(line)].join('\n')
}

/**
 * `escape` is for Markdown that leaves the app: what is text in the note stays text wherever it is read, and reading it back
 * gives the same note. Without it the text goes as written, which is what a model is given. `highlight: false` leaves highlighted
 * words plain, for places that would show the signs around them.
 */
export function docToMarkdown(from: Doc | null | undefined, o: { escape?: boolean; highlight?: boolean } = {}): string {
  if (!from) return ''
  const plain = <T extends DocNode | Doc>(n: T): T => ({ ...n, ...('marks' in n && n.marks ? { marks: n.marks.filter((m) => m.type !== 'highlight') } : {}), ...(n.content ? { content: n.content.map(plain) } : {}) })
  const doc = o.highlight === false ? plain(from) : from
  const escape = o.escape ?? false
  const block = (n: DocNode): string => {
    switch (n.type) {
      case 'heading': {
        const title = inlineMd(n.content, escape).replace(/(?<!\s)\s*\n/g, ' ')
        return `${'#'.repeat(Number(n.attrs?.level ?? 1))} ${escape ? title.replace(/(\s)(#+\s*)$/, '$1\\$2') : title}`
      }
      case 'bulletList': return (n.content ?? []).map((i) => item(i, '- ')).join('\n')
      case 'orderedList': return (n.content ?? []).map((i, k) => item(i, `${Number(n.attrs?.start ?? 1) + k}. `)).join('\n')
      case 'taskList': return (n.content ?? []).map((i) => item(i, i.attrs?.checked ? '- [x] ' : '- [ ] ')).join('\n')
      case 'blockquote': return (n.content ?? []).map((c) => block(c)).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n')
      case 'codeBlock': {
        const code = inlineMd(n.content)
        // a fence longer than any in the code, so the code cannot close it
        const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/^ {0,3}(`{3,})/gm)].map((m) => m[1]!.length + 1)))
        return `${fence}${String(n.attrs?.language ?? '').replace(/[\s`]/g, '')}\n${code}\n${fence}`
      }
      case 'horizontalRule': return '---'
      case 'image': return `![${String(n.attrs?.alt ?? '').replace(/[[\]]/g, '')}](${String(n.attrs?.src ?? '')})`
      case 'table': return tableMd(n, escape)
      default: return escape ? escapeStarts(inlineMd(n.content, true)) : inlineMd(n.content)
    }
  }
  // everything inside an item is indented to where its text starts, so images, code and paragraphs stay in the item
  const item = (n: DocNode, bullet: string): string => {
    const [first, ...rest] = n.content ?? []
    const pad = ' '.repeat(/^\d/.test(bullet) ? bullet.length : 2)
    const text = (first ? [first, ...rest] : []).map((c, k) => `${k ? (c.type === 'paragraph' ? '\n\n' : '\n') : ''}${block(c)}`).join('')
    return bullet + text.replace(/\n(?=[^\n])/g, `\n${pad}`)
  }
  return (doc.content ?? []).map((n) => block(n)).join('\n\n').trim()
}

/** A document as plain text that still shows what it is: bullets, numbers, what is done, and where links lead. */
export function docToPlain(doc: Doc | null | undefined): string {
  if (!doc) return ''
  const inline = (nodes: DocNode[] = []): string => {
    let out = '', label = '', link = ''
    const close = () => {
      // the address follows the words, unless the words are the address
      if (link) out += link === label || link === `mailto:${label}` || link === `https://${label}` ? label : `${label} (${link})`
      label = ''
      link = ''
    }
    for (const n of nodes) {
      const href = String(n.marks?.find((m) => m.type === 'link')?.attrs?.href ?? '')
      const to = /^(https?:|mailto:)/i.test(href) ? href : ''
      if (to !== link) close()
      const text = n.type === 'text' ? n.text ?? '' : n.type === 'hardBreak' ? '\n' : n.type === 'image' ? block(n) : inline(n.content)
      if (to) { link = to; label += text } else out += text
    }
    close()
    return out
  }
  const block = (n: DocNode): string => {
    switch (n.type) {
      case 'bulletList': return (n.content ?? []).map((i) => item(i, '- ')).join('\n')
      case 'orderedList': return (n.content ?? []).map((i, k) => item(i, `${Number(n.attrs?.start ?? 1) + k}. `)).join('\n')
      case 'taskList': return (n.content ?? []).map((i) => item(i, i.attrs?.checked ? '- [x] ' : '- [ ] ')).join('\n')
      case 'blockquote': return (n.content ?? []).map(block).join('\n').split('\n').map((l) => `> ${l}`).join('\n')
      case 'horizontalRule': return '---'
      case 'image': return n.attrs?.alt ? `[${String(n.attrs.alt)}]` : ''
      case 'table': return (n.content ?? []).map((r) => (r.content ?? []).map((c) => (c.content ?? []).map(block).join(' ').replace(/\s*\n\s*/g, ' ')).join('\t')).join('\n')
      default: return inline(n.content)
    }
  }
  const item = (n: DocNode, bullet: string): string => bullet + (n.content ?? []).map(block).join('\n').replace(/\n(?=[^\n])/g, `\n${' '.repeat(bullet.startsWith('-') ? 2 : bullet.length)}`)
  return (doc.content ?? []).map(block).join('\n\n').trim()
}

// Patterns are written so that no line, however long, is read more than a few times: this also reads what people paste.
const isTable = (lines: string[], i: number): boolean => lines[i]!.includes('|') && !!lines[i + 1]?.includes('|') && /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/.test(lines[i + 1]!.trim())
const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))

const LIST = /^(\s*)([-*+]|\d+[.)])\s+([^]*)$/
/** A line with more backticks after the first ones is text with code in it, not the start of a block. */
const FENCE = /^(`{3,})([^\s`]*)[^`]*$/
const IMAGE = /^!\[([^\]]*)\]\((acai-file:[^)\s]+)\)\s*$/
/** Lines that end the paragraph before them. */
const startsBlock = (line: string): boolean => /^(#{1,6}\s|>)/.test(line) || FENCE.test(line) || IMAGE.test(line) || LIST.test(line)

/**
 * The Markdown subset models write: headings, nested lists, tasks, quotes, code, tables, rules, bold, italic, strike, highlight, code, links.
 * Lines of one paragraph are joined with a space, as Markdown says; `breaks` keeps them apart, for text a person pastes.
 */
export function markdownToDoc(md: string, o: { breaks?: boolean } = {}): Doc {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const content: DocNode[] = []
  let i = 0
  const para = (text: string): DocNode => ({ type: 'paragraph', content: parseInline(text) })
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    const fence = FENCE.exec(line)
    if (fence) {
      const code: string[] = []
      for (i++; i < lines.length && !lines[i]!.startsWith(fence[1]!); i++) code.push(lines[i]!)
      i++
      content.push({ type: 'codeBlock', attrs: { language: fence[2] || null }, content: code.join('\n') ? [{ type: 'text', text: code.join('\n') }] : [] })
      continue
    }
    // `[^]` also takes U+2028, which `.` leaves out: such a heading would otherwise never be consumed
    const h = /^(#{1,6})\s+([^]*)$/.exec(line)
    if (h) { content.push({ type: 'heading', attrs: { level: Math.min(3, h[1]!.length) }, content: parseInline(h[2]!.replace(/(?<!\s)\s+#+$/, '')) }); i++; continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { content.push({ type: 'horizontalRule' }); i++; continue }
    const image = IMAGE.exec(line)
    if (image) { content.push({ type: 'image', attrs: { src: image[2], alt: image[1] || null } }); i++; continue }
    if (isTable(lines, i)) {
      const rows: string[][] = []
      for (; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) rows.push(cells(lines[i]!))
      rows.splice(1, 1)
      const width = rows[0]!.length
      content.push({ type: 'table', content: rows.map((r, k) => ({ type: 'tableRow', content: Array.from({ length: width }, (_, c) => ({ type: k ? 'tableCell' : 'tableHeader', content: (r[c] ?? '').split(/(?<!\\)<br\s*\/?>/i).map((x) => para(x.trim())) })) })) })
      continue
    }
    if (/^>\s?/.test(line)) {
      const q: string[] = []
      for (; i < lines.length && /^>\s?/.test(lines[i]!); i++) q.push(lines[i]!.replace(/^>\s?/, ''))
      content.push({ type: 'blockquote', content: markdownToDoc(q.join('\n'), o).content ?? [para('')] })
      continue
    }
    if (LIST.test(line)) {
      const block: string[] = []
      // an empty line ends the list unless the text after it still belongs to an item
      const inside = (l: string | undefined) => l !== undefined && (LIST.test(l) || /^(\s{2,}|\t)\S/.test(l))
      while (i < lines.length) {
        let next = i
        while (next < lines.length && !lines[next]!.trim()) next++
        if (!inside(lines[next])) break
        for (; i <= next; i++) block.push(lines[i]!.replace(/^\t+/, (tabs) => '    '.repeat(tabs.length)))
      }
      content.push(...parseList(block, o))
      continue
    }
    const text: string[] = []
    for (; i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!) && !isTable(lines, i); i++) text.push(lines[i]!.trimStart())
    content.push(para(joinLines(text, o)))
  }
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

/** A backslash that is not itself escaped. */
const ENDS_IN_BREAK = /(?<!\\)((?:\\\\)*)\\$/
/** Two spaces or a backslash at the end of a line keep the break after it. */
const joinLines = (lines: string[], o: { breaks?: boolean }): string => lines.map((l, k) => (k === lines.length - 1 ? l.trimEnd() : l.endsWith('  ') || ENDS_IN_BREAK.test(l) || o.breaks ? `${l.replace(ENDS_IN_BREAK, '$1').trimEnd()}\n` : `${l.trimEnd()} `)).join('')

function parseList(lines: string[], o: { breaks?: boolean }): DocNode[] {
  const out: DocNode[] = []
  const base = LIST.exec(lines[0]!)![1]!.length
  let i = 0
  while (i < lines.length) {
    const m = LIST.exec(lines[i]!)
    if (!m) { i++; continue }
    const task = /^\[([ xX])\]\s+([^]*)$/.exec(m[3]!)
    const type = task ? 'taskList' : /\d/.test(m[2]!) ? 'orderedList' : 'bulletList'
    const inner: string[] = []
    for (i++; i < lines.length; i++) {
      const next = LIST.exec(lines[i]!)
      if (next && next[1]!.length <= base) break
      inner.push(lines[i]!)
    }
    const indent = inner.reduce((least, l) => (l.trim() ? Math.min(least, /^ */.exec(l)![0].length) : least), Infinity)
    const text = task ? task[2]! : m[3]!
    const alone = FENCE.test(text) || IMAGE.test(text)
    const under = inner.map((l) => l.slice(indent))
    // lines right under the item go on with its text
    let more = 0
    while (!alone && more < under.length && under[more]!.trim() && !startsBlock(under[more]!) && !isTable(under, more)) more++
    const rest = [...(alone ? [text] : []), ...under.slice(more)]
    const node: DocNode = {
      type: task ? 'taskItem' : 'listItem', ...(task ? { attrs: { checked: task[1] !== ' ' } } : {}),
      content: [{ type: 'paragraph', content: alone ? [] : parseInline(joinLines([text, ...under.slice(0, more)], o)) }, ...(rest.some((l) => l.trim()) ? markdownToDoc(rest.join('\n'), o).content! : [])],
    }
    const last = out.at(-1)
    const start = type === 'orderedList' ? parseInt(m[2]!, 10) : 1
    if (last?.type === type) last.content!.push(node); else out.push({ type, ...(start !== 1 ? { attrs: { start } } : {}), content: [node] })
  }
  return out
}

// code spans and escaped characters are put aside first, so nothing in them is read as Markdown
const ASIDE = /(?<!`)(`+)(?!`)([^]*?[^`])\1(?!`)|\\([\\`*_~=[\]!<&#])|^([ \t]*)\\([#>+=:|-])|^([ \t]*\d{1,9})\\([.)])/gm
// highlighted text starts and ends where words do, so `a==1 && b==2` stays as it is;
// the label may have one word in brackets that is not a link, stops at any other `[`, and the address has a limit, so unclosed brackets cannot make this quadratic
const INLINE = /(\*\*[^*]+(?:\*[^*]+\*[^*]*)*\*\*)|(~~[^~]+~~)|(\*[^*\s][^*]*\*)|(\[(?:[^\][]|\[[^\][]*\](?!\())+\]\([^)\s]{1,4096}\))|((?<![\p{L}\p{N}=])==(?![\s=])(?:[^=\n]|=(?!=))+(?<!\s)==(?![\p{L}\p{N}=]))/u
// eslint-disable-next-line no-control-regex
const PLACE = /\u0001(\d+)\u0002/g

interface Kept { raw: string; text: string; code: boolean }

function parseInline(source: string): DocNode[] {
  const kept: Kept[] = []
  const keep = (raw: string, text: string, code = false): string => `\u0001${kept.push({ raw, text, code }) - 1}\u0002`
  const safe = source.replace(ASIDE, (all: string, _fence?: string, code?: string, char?: string, lead?: string, mark?: string, number?: string, dot?: string) => {
    // one space inside the backticks is only there to set them apart
    if (code !== undefined) return keep(all, /^ [^]*[^ ][^]* $/.test(code) ? code.slice(1, -1) : code, true)
    if (char !== undefined) return keep(all, char)
    if (mark !== undefined) return lead + keep(`\\${mark}`, mark)
    return number + keep(`\\${dot}`, dot!)
  })
  return inlineNodes(safe, kept)
}

function inlineNodes(text: string, kept: Kept[], marks: NonNullable<DocNode['marks']> = []): DocNode[] {
  const out: DocNode[] = []
  let rest = text
  const node = (t: string, m: NonNullable<DocNode['marks']>) => {
    const last = out.at(-1)
    // text on both sides of an escaped character is one run again
    if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(m)) last.text += t
    else out.push({ type: 'text', text: t, ...(m.length ? { marks: m } : {}) })
  }
  const push = (t: string) => t.split('\n').forEach((line, k) => {
    if (k) out.push({ type: 'hardBreak' })
    line.split(PLACE).forEach((part, i) => {
      if (i % 2) { const s = kept[Number(part)]!; node(s.text, s.code ? [...marks, { type: 'code' }] : marks) } else if (part) node(part, marks)
    })
  })
  while (rest) {
    const m = INLINE.exec(rest)
    if (!m) { push(rest); break }
    push(rest.slice(0, m.index))
    const t = m[0]
    if (m[1]) out.push(...inlineNodes(t.slice(2, -2), kept, [...marks, { type: 'bold' }]))
    else if (m[2]) out.push(...inlineNodes(t.slice(2, -2), kept, [...marks, { type: 'strike' }]))
    else if (m[5]) out.push(...inlineNodes(t.slice(2, -2), kept, [...marks, { type: 'highlight' }]))
    else if (m[3]) out.push(...inlineNodes(t.slice(1, -1), kept, [...marks, { type: 'italic' }]))
    else {
      const link = /^\[(.+)\]\(([^)\s]+)\)$/s.exec(t)!
      const href = link[2]!.replace(PLACE, (_all, i: string) => (kept[Number(i)]!.code ? kept[Number(i)]!.raw : kept[Number(i)]!.text))
      // only web and mail links become clickable
      if (/^(https?:|mailto:|acai:)/i.test(href)) out.push(...inlineNodes(link[1]!, kept, [...marks, { type: 'link', attrs: { href } }]))
      else push(link[1]!)
    }
    rest = rest.slice(m.index + t.length)
  }
  return out
}
