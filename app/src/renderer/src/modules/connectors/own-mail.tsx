/** A note's summary as a message in the person's own mail: seen here first, then opened there, where the person sends it. Needs no permission. */
import { useState } from 'react'
import { create } from 'zustand'
import type { AppError } from '@shared/contract'
import { calendarContract } from '@shared/contracts/calendar'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, Dialog, Field, Input, Select, Spinner, toast, toastError } from '../../ui'
import { guestsIn } from '../calendar/new-event-state'
import { app, connectors, saveTyped, useReason } from './common'
import { compose, guessMail, MAILS, type Mail } from './compose'

const calendar = client(calendarContract)
const useOwnMail = create<{ noteId: string | null }>(() => ({ noteId: null }))
export const sendByOwnMail = (noteId: string): void => useOwnMail.setState({ noteId })
const close = (): void => useOwnMail.setState({ noteId: null })

/** What the dialog says, by how much of the message the address carries. */
const NOTICE = { all: 'connectors.mail.all', head: 'connectors.mail.head', nothing: 'connectors.mail.whole' } as const

function OwnMail({ noteId }: { noteId: string }) {
  const { t } = useT()
  const reason = useReason()
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useSetting<Mail | null>('connectors.mailWith')
  const accounts = useQuery('connectors.mail.accounts', () => calendar.accounts())
  // what was just typed is saved first, so that it is in the text
  const found = useQuery(`connectors.mail:${noteId}`, async () => { await saveTyped(); return connectors.mailText({ noteId }) })
  const [to, setTo] = useState<string | null>(null)
  const [subject, setSubject] = useState<string | null>(null)
  const data = found.data
  const mail = chosen ?? guessMail(accounts.data ?? [])
  const { invited, wrong } = guestsIn(to ?? data?.to.join(', ') ?? '')
  const text = data ? `${data.date}\n\n${data.body}` : ''
  // what is on screen is what goes: the address and the copy are made from it
  const ready = data?.from && !wrong.length ? compose(mail, { to: invited, subject: subject ?? data.title, text }) : null
  const waiting = !data || (!accounts.data && !accounts.error)

  async function open(): Promise<void> {
    setBusy(true)
    try {
      if (ready!.copy !== null) {
        await app.copy({ text: ready!.copy })
        toast(t(ready!.carries === 'head' ? 'connectors.mail.copied' : 'connectors.mail.copiedWhole'))
      }
      await app.openExternal({ url: ready!.url })
      close()
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={close} title={t('connectors.mail.title')} description={t('connectors.mail.body')} width={560} footer={
      <>
        <Button variant="ghost" onClick={close}>{t(data?.from ? 'common.cancel' : 'common.close')}</Button>
        {!waiting && data?.from && <Button variant="primary" disabled={busy || !ready} onClick={() => void open()}>{t(ready && ready.copy !== null ? 'connectors.mail.copyOpen' : 'connectors.mail.open')}</Button>}
      </>
    }>
      {found.error ? <p role="alert" className="text-[12px] text-danger">{reason((found.error as AppError).code, found.error.message)}</p> : waiting ? <Spinner /> : !data?.from ? (
        <p role="status" className="text-[12px] text-ink-2">{t('connectors.mail.nothing')}</p>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-ink-2" aria-hidden>{t('connectors.mail.with')}</span>
            <Select<Mail> label={t('connectors.mail.with')} className="w-full" value={mail} onChange={(m) => { setChosen(m).catch(toastError) }} options={MAILS.map((m) => ({ value: m, label: t(`connectors.mail.with.${m}`) }))} />
          </div>
          <Field label={t('connectors.mail.to')} hint={t('connectors.mail.to.hint')} error={wrong.length ? t('connectors.mail.to.wrong', { list: wrong.join(', ') }) : null}>
            <Input value={to ?? data.to.join(', ')} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label={t('connectors.mail.subject')}><Input maxLength={300} value={subject ?? data.title} onChange={(e) => setSubject(e.target.value)} /></Field>
          {data.from === 'notes' && <p className="text-[12px] text-ink-2">{t('connectors.mail.notes')}</p>}
          <pre role="region" aria-label={t('connectors.mail.text')} tabIndex={0} className="selectable max-h-[20vh] overflow-y-auto rounded-lg border border-line bg-fill px-3 py-2 font-sans text-[12px]/5 break-words whitespace-pre-wrap">{text}</pre>
          {ready && <p className={ready.copy === null ? 'text-[12px] text-ink-2' : 'text-[12px] text-warning'}>{t(ready.carries === 'all' && mail === 'program' ? 'connectors.mail.all.program' : NOTICE[ready.carries])}</p>}
        </div>
      )}
    </Dialog>
  )
}

export function OwnMailHost() {
  const noteId = useOwnMail((s) => s.noteId)
  return noteId ? <OwnMail key={noteId} noteId={noteId} /> : null
}
