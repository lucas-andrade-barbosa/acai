import { Fragment, memo, useMemo, type ReactNode } from 'react'
import { appContract } from '@shared/contracts/app'
import { markdownToDoc } from '@shared/doc'
import type { DocNode } from '@shared/types'
import { client } from '../core/api'
import { go } from '../core/router'
import { cx, toastError } from './index'

export type LinkRenderer = (href: string, text: ReactNode) => ReactNode | undefined

/** `acai:/note/<id>` goes somewhere in the app; anything else opens in the person's browser. */
export function follow(href: string): void {
  const inside = /^acai:\/{0,2}(\/.*)$/i.exec(href)
  if (inside) go(inside[1]!); else client(appContract).openExternal({ url: href }).catch(toastError)
}

/** Read-only Markdown, drawn as elements: nothing in it can run or load. `link` may draw some links its own way. */
export const Markdown = memo(function Markdown({ text, link, className }: { text: string; link?: LinkRenderer | undefined; className?: string }) {
  const doc = useMemo(() => markdownToDoc(text), [text])
  return <div className={cx('prose-note selectable', className)}>{doc.content?.map((n, i) => <Fragment key={i}>{block(n, link)}</Fragment>)}</div>
})

const many = (nodes: DocNode[] | undefined, link?: LinkRenderer): ReactNode => nodes?.map((n, i) => <Fragment key={i}>{block(n, link)}</Fragment>)
const inline = (nodes: DocNode[] | undefined, link?: LinkRenderer): ReactNode => nodes?.map((n, i) => <Fragment key={i}>{span(n, link)}</Fragment>)
function block(n: DocNode, link?: LinkRenderer): ReactNode {
  switch (n.type) {
    case 'heading': { const H = `h${Math.min(3, Number(n.attrs?.level ?? 3))}` as 'h1' | 'h2' | 'h3'; return <H>{inline(n.content, link)}</H> }
    case 'bulletList': return <ul>{many(n.content, link)}</ul>
    case 'orderedList': return <ol>{many(n.content, link)}</ol>
    case 'taskList': return <ul data-type="taskList">{many(n.content, link)}</ul>
    case 'listItem': return <li>{many(n.content, link)}</li>
    case 'taskItem': return <li data-checked={!!n.attrs?.checked}><input type="checkbox" checked={!!n.attrs?.checked} readOnly tabIndex={-1} className="pointer-events-none mt-1.5 self-start accent-[var(--accent)]" /><div>{many(n.content, link)}</div></li>
    case 'blockquote': return <blockquote>{many(n.content, link)}</blockquote>
    case 'codeBlock': return <pre><code>{n.content?.map((c) => c.text).join('')}</code></pre>
    case 'horizontalRule': return <hr />
    default: return <p>{inline(n.content, link)}</p>
  }
}
function span(n: DocNode, link?: LinkRenderer): ReactNode {
  if (n.type === 'hardBreak') return <br />
  let out: ReactNode = n.text
  for (const m of n.marks ?? []) {
    if (m.type === 'bold') out = <strong>{out}</strong>
    else if (m.type === 'italic') out = <em>{out}</em>
    else if (m.type === 'strike') out = <s>{out}</s>
    else if (m.type === 'highlight') out = <mark>{out}</mark>
    else if (m.type === 'code') out = <code>{out}</code>
    else if (m.type === 'link') { const href = String(m.attrs?.href ?? ''); out = link?.(href, out) ?? <a href={href} onClick={(e) => { e.preventDefault(); follow(href) }}>{out}</a> }
  }
  return out
}
