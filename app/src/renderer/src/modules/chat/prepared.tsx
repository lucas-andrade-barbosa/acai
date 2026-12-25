import { useState } from 'react'
import { CalendarPlus, Mail, MessageSquare, Send } from 'lucide-react'
import type { Prepared } from '@shared/contracts/chat'
import { useT } from '../../core/i18n'
import { Button, toastError } from '../../ui'
import { openPrepared } from './live'

/** What an answer prepared. The button opens the screen that sends or creates it, with everything filled in: nothing leaves from here. */
export function PreparedCards({ all }: { all: Prepared[] }) { return <>{all.map((p) => <Card key={p.id} p={p} />)}</> }

function Card({ p }: { p: Prepared }) {
  const { t, lang } = useT()
  const [busy, setBusy] = useState(false)
  const Icon = p.kind === 'event' ? CalendarPlus : p.where === 'email' ? Mail : MessageSquare
  const kind = t(`chat.prepared.${p.kind === 'event' ? 'event' : p.where}`)
  const time = (at: number, day: boolean) => new Date(at).toLocaleString(lang, { ...(day ? { dateStyle: 'full' as const } : {}), timeStyle: 'short' })
  const about = p.kind === 'message' ? (p.where === 'email' ? [p.to.length ? t('chat.prepared.to', { list: p.to.join(', ') }) : t('chat.prepared.toNobody')] : [])
    : [`${time(p.startsAt, true)} - ${time(p.endsAt, new Date(p.startsAt).toDateString() !== new Date(p.endsAt).toDateString())}`, p.guests.length ? t('chat.prepared.guests', { list: p.guests.join(', ') }) : '', p.location ? t('chat.prepared.place', { place: p.location }) : '']
  const open = async () => { setBusy(true); try { await openPrepared(p) } catch (e) { toastError(e) } finally { setBusy(false) } }
  return (
    <section aria-label={p.title ? t('chat.prepared.named', { kind, title: p.title }) : kind} className="mt-3 rounded-xl border border-line">
      <header className="flex items-start gap-2 px-3 pt-2.5 pb-2">
        <Icon size={14} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px]/5">
          <p className="font-medium">{kind}</p>
          {p.title && <p className="break-words">{p.title}</p>}
          {about.filter(Boolean).map((line, i) => <p key={i} className="text-[12px] break-words text-ink-2">{line}</p>)}
        </div>
      </header>
      {p.text && <div role="group" tabIndex={0} aria-label={t('chat.prepared.text')} className="selectable max-h-80 overflow-y-auto border-t border-line px-3 py-2 text-[13px]/5 break-words whitespace-pre-wrap">{p.text}</div>}
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
        <Button size="sm" variant="primary" icon={p.kind === 'event' ? CalendarPlus : Send} disabled={busy} onClick={() => void open()}>{t(p.kind === 'event' ? 'chat.prepared.checkEvent' : 'chat.prepared.check')}</Button>
        <p className="min-w-0 text-[12px] text-ink-2">{t(p.kind === 'event' ? 'chat.prepared.notEvent' : 'chat.prepared.not')}</p>
      </div>
    </section>
  )
}
