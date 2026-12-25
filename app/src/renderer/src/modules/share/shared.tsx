import { createElement, type ReactNode } from 'react'
import { ArrowLeft, ExternalLink, Users } from 'lucide-react'
import type { Doc, DocNode } from '@shared/types'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, Empty, Page, Spinner } from '../../ui'
import { Comments } from '../shared-folders/comments'
import { openExternal, share, useServer } from './state'

const WEB = /^(https?:|mailto:)/i
const TAGS: Record<string, string> = { paragraph: 'p', bulletList: 'ul', orderedList: 'ol', listItem: 'li', taskList: 'ul', taskItem: 'li', blockquote: 'blockquote', codeBlock: 'pre' }

/** A note from the server, to read. Its links open in the browser; nothing in it is treated as markup. */
function node(n: DocNode, key: number): ReactNode {
  if (n.type === 'text') {
    return (n.marks ?? []).reduce<ReactNode>((inner, m) => {
      if (m.type === 'bold') return <strong key={key}>{inner}</strong>
      if (m.type === 'italic') return <em key={key}>{inner}</em>
      if (m.type === 'strike') return <s key={key}>{inner}</s>
      if (m.type === 'code') return <code key={key}>{inner}</code>
      const href = String(m.attrs?.href ?? '')
      if (m.type !== 'link' || !WEB.test(href)) return inner
      return <button key={key} type="button" className="text-accent underline" title={href} onClick={() => openExternal(href)}>{inner}</button>
    }, n.text ?? '')
  }
  if (n.type === 'hardBreak') return <br key={key} />
  if (n.type === 'horizontalRule') return <hr key={key} className="my-4 border-line" />
  const children = (n.content ?? []).map(node)
  if (n.type === 'heading') return <h2 key={key} className="mt-5 mb-2 text-[15px] font-semibold">{children}</h2>
  const className = n.type === 'bulletList' ? 'list-disc pl-5' : n.type === 'orderedList' ? 'list-decimal pl-5' : n.type === 'taskList' ? 'pl-1'
    : n.type === 'taskItem' ? 'flex gap-2' : n.type === 'blockquote' ? 'border-l-2 border-line pl-3 text-ink-2' : n.type === 'codeBlock' ? 'overflow-x-auto rounded-lg bg-fill p-3' : 'my-1'
  if (n.type === 'taskItem') return <li key={key} className={className}><span aria-hidden>{n.attrs?.checked ? '☑' : '☐'}</span><div>{children}</div></li>
  return createElement(TAGS[n.type] ?? 'div', { key, className }, children)
}
const DocView = ({ doc }: { doc: Doc }) => <div className="selectable text-[14px]/6">{(doc.content ?? []).map(node)}</div>

export function SharedList() {
  const { t, lang } = useT()
  const server = useServer()
  const q = useQuery(server?.user ? `shared-with-me:${server.user.id}` : null, () => share.sharedWithMe())
  return (
    <Page title={t('share.withMe')}>
      {!server ? <Spinner /> : !server.user ? <Empty icon={Users} title={t('share.needServer')}><Button onClick={() => go('/settings/server')}>{t('share.setUp')}</Button></Empty>
        : q.error ? <Empty icon={Users} title={t('share.withMe.failed')}><Button onClick={q.reload}>{t('common.retry')}</Button></Empty>
          : q.loading ? <Spinner /> : !q.data?.length ? <Empty icon={Users} title={t('share.withMe.empty')} /> : (
            <ul>{q.data.map((n) => <li key={n.id}><button type="button" onClick={() => go(`/shared/${n.id}`)} className="flex h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-fill"><Users size={16} className="text-ink-3" aria-hidden /><span className="flex-1 truncate font-medium">{n.title || t('common.untitled')}</span><span className="truncate text-[12px] text-ink-3">{n.owner}</span><time className="text-[12px] text-ink-3">{new Date(n.updatedAt).toLocaleDateString(lang)}</time></button></li>)}</ul>
          )}
    </Page>
  )
}

export function SharedScreen({ params }: { params: Record<string, string> }) {
  const { t, lang } = useT()
  const server = useServer()
  const q = useQuery(server?.user ? `shared:${params.id}` : null, () => share.shared({ id: params.id! }))
  if (q.error) return <Empty icon={Users} title={t('share.withMe.gone')}><Button onClick={() => go('/shared')}>{t('share.withMe')}</Button></Empty>
  if (!q.data) return <div className="p-8"><Spinner /></div>
  const note = q.data
  return (
    <Page actions={<Button icon={ExternalLink} onClick={() => openExternal(note.url)}>{t('share.open')}</Button>} title={note.title || t('common.untitled')}>
      <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => go('/shared')}>{t('share.withMe')}</Button>
      <p className="mt-2 mb-5 text-[12px] text-ink-3">{t('share.by', { name: note.owner })} · {new Date(note.updatedAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' })}</p>
      <DocView doc={note.doc} />
      {!!note.transcript?.length && <section aria-label={t('share.transcript')} className="mt-8"><h2 className="mb-2 text-[15px] font-semibold">{t('share.transcript')}</h2>
        <ol className="selectable space-y-1.5 text-[13px]">{note.transcript.map((l, i) => <li key={i}>{l.speaker && <strong>{l.speaker}: </strong>}{l.text}</li>)}</ol></section>}
      <section aria-label={t('sharedFolders.comments')} className="mt-8"><h2 className="mb-3 text-[15px] font-semibold">{t('sharedFolders.comments')}</h2><Comments to={{ shareId: note.id }} /></section>
    </Page>
  )
}
