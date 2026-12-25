import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Cable, Check, X } from 'lucide-react'
import type { OutsideAsk, OutsideUsed } from '@shared/contracts/chat'
import { useT } from '../../core/i18n'
import { Button, toastError } from '../../ui'
import { Card, CARD_TEXT } from './card'
import { chat } from './live'

/** A tool of an outside server that the model wants to use: who gets it, and all that would be sent. */
export function Ask({ a }: { a: OutsideAsk }) {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  // the answer waits, so it has to be seen; the focus stays where the person is typing
  useEffect(() => { void card.current?.scrollIntoView({ block: 'nearest' }) }, [])
  // the card goes away, and the focus would be lost with it
  const leave = () => { const at = card.current; if (at?.contains(document.activeElement)) at.closest<HTMLElement>('[role="log"]')?.focus() }
  useLayoutEffect(() => leave, [])
  const answer = (allow: boolean) => { leave(); setBusy(true); chat.answerAsk({ id: a.id, allow }).catch((e: unknown) => { setBusy(false); toastError(e) }) }
  return (
    <div ref={card}>
      <Card label={t('chat.ask.outside', { server: a.server })} icon={Cable} title={t('chat.ask.outside', { server: a.server })}
        // what the server calls its tool comes last and in quotes, so that it cannot pass for the line of the app
        about={<><span className="block wrap-anywhere">{a.address}</span><span className="block">{t(a.changes ? 'chat.ask.changes' : 'chat.ask.reads')}</span><span className="block wrap-anywhere">{t('chat.ask.tool', { tool: a.tool })}</span></>} status=""
        buttons={<><Button size="sm" variant="primary" icon={Check} disabled={busy} onClick={() => answer(true)}>{t('chat.ask.allow')}</Button><Button size="sm" variant="ghost" icon={X} disabled={busy} onClick={() => answer(false)}>{t('chat.ask.refuse')}</Button></>}>
        <div role="group" tabIndex={0} aria-label={t('chat.ask.sent')} className={CARD_TEXT}>
          <p className="px-3 text-[12px] text-ink-2">{t(a.sent.length ? 'chat.ask.sent' : 'chat.ask.nothing')}</p>
          <dl>{a.sent.map((s, i) => <div key={i} className="px-3 py-1"><dt className="text-[12px] text-ink-2 wrap-anywhere">{s.name}</dt><dd className="wrap-anywhere whitespace-pre-wrap">{s.value || '""'}</dd></div>)}</dl>
        </div>
      </Card>
    </div>
  )
}

/** Says aloud that something waits for the person. An answer being written is not read out, so this stays outside it. */
export function Waiting({ asks }: { asks: OutsideAsk[] | undefined }) {
  const { t } = useT()
  const a = asks?.[0]
  return <p role="status" className="sr-only">{a ? `${t('chat.ask.outside', { server: a.server })} ${t(a.changes ? 'chat.ask.changes' : 'chat.ask.reads')}` : ''}</p>
}

/** Which servers had a part in an answer, and what did not work. */
export function Outside({ used }: { used: OutsideUsed[] }) {
  const { t } = useT()
  const lines = [...new Set(used.map((u) => [u.server && t(`chat.outside.${u.outcome}`, { server: u.server, tool: u.tool }), u.why && t(`chat.outside.why.${u.why}`)].filter(Boolean).join(' ')))]
  return <ul aria-label={t('chat.outside')} className="mt-2 space-y-1">{lines.map((l) => <li key={l} className="flex items-start gap-2 text-[13px] text-ink-2 wrap-anywhere"><Cable size={14} className="mt-0.5 shrink-0" aria-hidden />{l}</li>)}</ul>
}
