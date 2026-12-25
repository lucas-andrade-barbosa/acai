import { imageWidth } from './doc'
import type { Doc, DocNode } from './types'

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const TAGS: Record<string, string> = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code', highlight: 'mark' }

/**
 * A document as HTML that is safe to show, copy or print: all text is escaped and only web and mail links stay links.
 * `image` gives the address an image is loaded from; without one its description is written instead.
 */
export function docToHtml(doc: Doc, image: (src: string) => string | null = () => null): string {
  const inline = (n: DocNode): string => {
    if (n.type === 'hardBreak') return '<br>'
    if (n.type !== 'text') return n.type === 'image' ? block(n) : (n.content ?? []).map(inline).join('')
    return (n.marks ?? []).reduce((t, m) => {
      const href = m.type === 'link' ? String(m.attrs?.href ?? '') : ''
      if (href) return /^(https?:|mailto:)/i.test(href) ? `<a href="${escapeHtml(href)}">${t}</a>` : t
      const tag = TAGS[m.type]
      return tag ? `<${tag}>${t}</${tag}>` : t
    }, escapeHtml(n.text ?? ''))
  }
  const all = (nodes: DocNode[] | undefined): string => (nodes ?? []).map(block).join('')
  const block = (n: DocNode): string => {
    switch (n.type) {
      case 'paragraph': return `<p>${inline({ ...n, type: 'inline' }) || '<br>'}</p>`
      case 'heading': { const h = `h${Math.min(6, Math.max(1, Number(n.attrs?.level) || 1))}`; return `<${h}>${inline({ ...n, type: 'inline' })}</${h}>` }
      case 'bulletList': return `<ul>${all(n.content)}</ul>`
      case 'orderedList': { const start = Number(n.attrs?.start ?? 1); return `<ol${start > 1 ? ` start="${Math.floor(start)}"` : ''}>${all(n.content)}</ol>` }
      case 'listItem': return `<li>${all(n.content)}</li>`
      case 'taskList': return `<ul style="list-style:none;padding-left:4px">${all(n.content)}</ul>`
      case 'taskItem': {
        // the box goes inside the first line, so it stays beside the text wherever this is pasted
        const [first, ...rest] = n.content ?? []
        return `<li><p>${n.attrs?.checked ? '☑' : '☐'} ${first ? inline({ ...first, type: 'inline' }) : ''}</p>${all(rest)}</li>`
      }
      case 'blockquote': return `<blockquote>${all(n.content)}</blockquote>`
      case 'codeBlock': return `<pre><code>${inline({ ...n, type: 'inline' })}</code></pre>`
      case 'horizontalRule': return '<hr>'
      case 'image': {
        const alt = String(n.attrs?.alt ?? ''), src = image(String(n.attrs?.src ?? '')), width = imageWidth(n.attrs?.width)
        return src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${width ? ` width="${width}"` : ''}>` : alt ? `<p><em>[${escapeHtml(alt)}]</em></p>` : ''
      }
      case 'table': return `<table><tbody>${all(n.content)}</tbody></table>`
      case 'tableRow': return `<tr>${all(n.content)}</tr>`
      case 'tableHeader': case 'tableCell': {
        const tag = n.type === 'tableHeader' ? 'th' : 'td'
        const span = (['colspan', 'rowspan'] as const).map((k) => { const v = Math.floor(Number(n.attrs?.[k] ?? 1)); return v > 1 ? ` ${k}="${v}"` : '' }).join('')
        return `<${tag}${span}>${all(n.content)}</${tag}>`
      }
      case 'text': case 'hardBreak': return inline(n)
      default: return n.content?.some((c) => c.type === 'text') ? `<p>${n.content.map(inline).join('')}</p>` : all(n.content)
    }
  }
  return all(doc.content)
}
