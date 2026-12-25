/** Turns a note document into markup. Only the node types listed here exist on the page; all text is escaped. */
import type { Doc, DocNode } from '../protocol.ts'
import { html, type Html } from './html.ts'
import { t, type Lang } from './i18n.ts'

function safeHref(value: unknown): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null
  const url = new URL(value)
  return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null
}

function text(n: DocNode): Html {
  return (n.marks ?? []).reduce<Html>((inner, mark) => {
    if (mark.type === 'bold') return html`<strong>${inner}</strong>`
    if (mark.type === 'italic') return html`<em>${inner}</em>`
    if (mark.type === 'strike') return html`<s>${inner}</s>`
    if (mark.type === 'highlight') return html`<mark>${inner}</mark>`
    if (mark.type === 'code') return html`<code>${inner}</code>`
    if (mark.type !== 'link') return inner
    const href = safeHref(mark.attrs?.href)
    return href ? html`<a href="${href}" rel="noopener noreferrer nofollow ugc">${inner}</a>` : inner
  }, html`${n.text ?? ''}`)
}

const span = (value: unknown): number => Math.min(100, Math.max(1, Math.trunc(Number(value)) || 1))

function render(n: DocNode, lang: Lang): Html {
  const children = (): Html[] => (n.content ?? []).map((c) => render(c, lang))
  switch (n.type) {
    case 'text': return text(n)
    case 'hardBreak': return html`<br>`
    case 'paragraph': return html`<p>${children()}</p>`
    case 'heading': {
      // the page's title is the only h1
      const level = Math.min(3, Math.max(1, Number(n.attrs?.level) || 1))
      return level === 1 ? html`<h2>${children()}</h2>` : level === 2 ? html`<h3>${children()}</h3>` : html`<h4>${children()}</h4>`
    }
    case 'bulletList': return html`<ul>${children()}</ul>`
    case 'orderedList': return html`<ol>${children()}</ol>`
    case 'listItem': return html`<li>${children()}</li>`
    case 'taskList': return html`<ul class="tasks">${children()}</ul>`
    case 'taskItem': return n.attrs?.checked
      ? html`<li><span aria-hidden="true">☑</span><span class="sr">${t(lang, 'doc.task.done')}</span> ${children()}</li>`
      : html`<li><span aria-hidden="true">☐</span><span class="sr">${t(lang, 'doc.task.open')}</span> ${children()}</li>`
    case 'blockquote': return html`<blockquote>${children()}</blockquote>`
    case 'codeBlock': return html`<pre><code>${children()}</code></pre>`
    case 'horizontalRule': return html`<hr>`
    case 'table': return html`<div class="table" tabindex="0"><table><tbody>${children()}</tbody></table></div>`
    case 'tableRow': return html`<tr>${children()}</tr>`
    case 'tableHeader': return html`<th colspan="${span(n.attrs?.colspan)}" rowspan="${span(n.attrs?.rowspan)}">${children()}</th>`
    case 'tableCell': return html`<td colspan="${span(n.attrs?.colspan)}" rowspan="${span(n.attrs?.rowspan)}">${children()}</td>`
    // the picture itself stays on the author's computer: the page says that there was one
    case 'image': {
      const alt = typeof n.attrs?.alt === 'string' ? n.attrs.alt.trim() : ''
      return html`<p class="muted">${alt ? t(lang, 'doc.image', { alt }) : t(lang, 'doc.image.unnamed')}</p>`
    }
    default: return html`${children()}`
  }
}

export const renderDoc = (doc: Doc, lang: Lang): Html => html`<div class="doc">${(doc.content ?? []).map((n) => render(n, lang))}</div>`
