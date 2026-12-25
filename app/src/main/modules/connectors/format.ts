/** Shapes a note's Markdown into what each service reads. */
import { markdownToDoc } from '@shared/doc'
import type { DocNode } from '@shared/types'

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A link that leads somewhere for whoever reads it: an `acai:` address only means something inside the app. */
const outside = (href: unknown): boolean => /^(https?:|mailto:)/i.test(String(href ?? ''))

export function markdownToHtml(markdown: string): string {
  if (!markdown.trim()) return ''
  const inline = (nodes: DocNode[] = []): string => nodes.map((n) => {
    if (n.type === 'hardBreak') return '<br>'
    if (n.type !== 'text') return inline(n.content)
    return (n.marks ?? []).reduce((t, m) => {
      if (m.type === 'bold') return `<strong>${t}</strong>`
      if (m.type === 'italic') return `<em>${t}</em>`
      if (m.type === 'strike') return `<s>${t}</s>`
      if (m.type === 'code') return `<code>${t}</code>`
      if (m.type === 'link' && outside(m.attrs?.href)) return `<a href="${escapeHtml(String(m.attrs?.href ?? ''))}">${t}</a>`
      return t
    }, escapeHtml(n.text ?? ''))
  }).join('')
  // a picture kept in Açaí cannot travel with the text: say one was there
  const picture = (n: DocNode): string => `[🖼${n.attrs?.alt ? ` ${escapeHtml(String(n.attrs.alt))}` : ''}]`
  const item = (n: DocNode): string => {
    const [first, ...rest] = n.content ?? []
    const box = n.type === 'taskItem' ? (n.attrs?.checked ? '☑ ' : '☐ ') : ''
    return `<li>${box}${inline(first?.content)}${rest.map(block).join('')}</li>`
  }
  const block = (n: DocNode): string => {
    switch (n.type) {
      case 'heading': return `<h${Number(n.attrs?.level ?? 1)}>${inline(n.content)}</h${Number(n.attrs?.level ?? 1)}>`
      case 'bulletList': case 'taskList': return `<ul>${(n.content ?? []).map(item).join('')}</ul>`
      case 'orderedList': return `<ol${n.attrs?.start ? ` start="${Number(n.attrs.start)}"` : ''}>${(n.content ?? []).map(item).join('')}</ol>`
      case 'table': return `<table border="1" cellpadding="4" style="border-collapse:collapse">${(n.content ?? []).map((row) => `<tr>${(row.content ?? []).map((c) => { const tag = c.type === 'tableHeader' ? 'th' : 'td'; return `<${tag}>${(c.content ?? []).map((p) => inline(p.content)).join('<br>')}</${tag}>` }).join('')}</tr>`).join('')}</table>`
      case 'image': return `<p>${picture(n)}</p>`
      case 'blockquote': return `<blockquote>${(n.content ?? []).map(block).join('')}</blockquote>`
      case 'codeBlock': return `<pre>${inline(n.content)}</pre>`
      case 'horizontalRule': return '<hr>'
      default: return `<p>${inline(n.content)}</p>`
    }
  }
  return (markdownToDoc(markdown).content ?? []).map(block).join('')
}

/**
 * What the HTML of `markdownToHtml` reads as, from the same parsed document: for a preview that shows the message
 * itself and not its Markdown. Link addresses are written out, so where each one goes is seen.
 */
export function htmlText(markdown: string): string {
  if (!markdown.trim()) return ''
  const inline = (nodes: DocNode[] = []): string => {
    let out = ''
    let label = ''
    nodes.forEach((n, i) => {
      const piece = n.type === 'hardBreak' ? '\n' : n.type === 'text' ? n.text ?? '' : inline(n.content)
      out += piece
      const href = n.marks?.find((m) => m.type === 'link')?.attrs?.href
      if (!href || !outside(href)) return
      label += piece
      // one address after the whole link, however many pieces its label has
      if (nodes[i + 1]?.marks?.some((m) => m.type === 'link' && m.attrs?.href === href)) return
      if (label !== href) out += ` (${String(href)})`
      label = ''
    })
    return out
  }
  const under = (text: string, lead: string): string => lead + text.replace(/\n/g, `\n${' '.repeat(lead.length)}`)
  const item = (n: DocNode, bullet: string): string => {
    const [first, ...rest] = n.content ?? []
    const box = n.type === 'taskItem' ? (n.attrs?.checked ? '☑ ' : '☐ ') : ''
    return under([box + inline(first?.content), ...rest.map(block)].join('\n'), bullet)
  }
  const block = (n: DocNode): string => {
    switch (n.type) {
      case 'bulletList': case 'taskList': return (n.content ?? []).map((i) => item(i, '• ')).join('\n')
      case 'orderedList': return (n.content ?? []).map((i, k) => item(i, `${Number(n.attrs?.start ?? 1) + k}. `)).join('\n')
      case 'blockquote': return (n.content ?? []).map(block).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n')
      case 'table': return (n.content ?? []).map((row) => (row.content ?? []).map((c) => (c.content ?? []).map((p) => inline(p.content)).join(' / ')).join(' | ')).join('\n')
      case 'image': return `[🖼${n.attrs?.alt ? ` ${String(n.attrs.alt)}` : ''}]`
      case 'horizontalRule': return '---'
      default: return inline(n.content)
    }
  }
  return (markdownToDoc(markdown).content ?? []).map(block).join('\n\n')
}

/** Plain text that keeps lists readable, for services that show text as typed. */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\(acai:[^)\s]*\)/gi, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|~~|`)/g, '')
}

const lines = (text: string): string => text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', amp: '&', nbsp: ' ', '#39': "'", '#x27': "'" }
/** What a record's HTML says, as bare words, to show it and to compare it. */
export const htmlWords = (html: string): string => lines(html
  // where a link goes is part of what it says: a corrected address has to read as a change
  .replace(/<a\b[^>]*?\shref=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, _quote: string, href: string, label: string) => (label.replace(/<[^>]+>/g, '') === href ? label : `${label} (${href})`))
  .replace(/<br\s*\/?>|<hr\s*\/?>|<\/(p|h[1-6]|li|blockquote|pre|div|ul|ol)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&(lt|gt|quot|amp|nbsp|#39|#x27);/g, (_, name: string) => ENTITIES[name]!))
/** The same for a record kept as Markdown, which a service may give back with other list and emphasis marks. */
export const markdownWords = (markdown: string): string => lines(markdownToText(markdown)
  .replace(/^\s*[*+-]\s+/gm, '- ').replace(/(^|\s)[*_]+|[*_]+(?=\s|$)/gm, '$1').replace(/\\(?=\S)/g, ''))

/** Cuts long text into pieces no longer than `max`, breaking between lines when it can. */
export function chunks(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max)
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max)
    if (cut < max / 2) cut = max
    out.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) out.push(rest)
  return out
}

export const truncate = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`)

/** A preview of something addressed to, or looked up by, people: they are listed first. */
export const withPeople = (lang: 'pt-BR' | 'en', label: { pt: string; en: string }, emails: string[], text: string, more = 0): string =>
  `${lang === 'en' ? label.en : label.pt}: ${emails.join(', ') || (lang === 'en' ? 'nobody' : 'ninguém')}${more ? (lang === 'en' ? ` (+${more} not looked up)` : ` (+${more} não procurados)`) : ''}\n\n${text}`
const LOOKED_UP = { pt: 'Contatos procurados', en: 'Contacts looked up' }
/** A preview for a CRM, which finds the meeting's people by address and writes on them. */
export const forContacts = (p: { lang: 'pt-BR' | 'en'; emails: string[]; more?: number; title: string; date: string; body: string }): string =>
  withPeople(p.lang, LOOKED_UP, p.emails, `# ${p.title}\n${p.date}\n\n${p.body}`, p.more)

/** A value safe inside YAML front matter. */
export const yaml = (v: string): string => JSON.stringify(v)
