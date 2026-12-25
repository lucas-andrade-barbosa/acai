import { useEffect, useRef, useState } from 'react'
import { PhoneCall, X } from 'lucide-react'
import { BROWSERS, CALL_APPS, MAC_CALL_APPS, callsContract, type CallApp, type CallQuestion } from '@shared/contracts/calls'
import { transcribeContract } from '@shared/contracts/transcribe'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { isMac } from '../../core/platform'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, Dialog, IconButton, MultiSelect, Row, Section, Select, Switch, toast } from '../../ui'
import { useNotice } from '../privacy/notice'
import { copyText, startFailed, useRecording } from './live'

const calls = client(callsContract), speech = client(transcribeContract)

/** A call should be recorded, but recording was never turned on: says what it does, and turning it on is the person's own click. */
function Setup() {
  const { t } = useT()
  const [app, setApp] = useState<string | null>(null)
  const [, turnOn] = useSetting<boolean>('recording.enabled')
  /** nobody can write the words down yet, so recording cannot begin either */
  const [gap, setGap] = useState(false)
  const [busy, setBusy] = useState(false)
  useEvent(callsContract, 'setup', (s) => {
    speech.status().then((now) => setGap(now.gap !== null && !now.coming), () => setGap(false)).finally(() => setApp(s.app))
  })
  const close = () => setApp(null)
  const no = () => { close(); if (app) calls.answer({ kind: 'record', app, yes: false }).catch(startFailed) }
  const yes = async () => {
    if (!app) return
    setBusy(true)
    try {
      await turnOn(true)
      close()
      if (gap) return go('/settings/speech')
      if ((await calls.state()).question?.app !== app) return toast(t('calls.setup.done'))
      await calls.answer({ kind: 'record', app, yes: true })
    } catch (e) { startFailed(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={app !== null} onClose={close} title={t('calls.setup.title')} description={t('calls.setup.body')}
      footer={<><Button onClick={no}>{t('calls.card.no')}</Button><Button variant="primary" disabled={busy} onClick={() => void yes()}>{t(gap ? 'calls.setup.next' : 'calls.setup.yes')}</Button></>}>
      <div className="space-y-2 text-[13px] text-ink-2">{gap && <p>{t('calls.setup.words')}</p>}<p>{t('calls.setup.testing')}</p></div>
    </Dialog>
  )
}

export const CallCard = () => <><Setup /><Question /></>
/** Asks about a call that another program is in. Closing the card is a no, here and in the notification. */
function Question() {
  const { t } = useT()
  const [q, setQ] = useState<CallQuestion | null>(null)
  const idle = useRecording((s) => s.state === 'idle')
  const [minutes] = useSetting<number>('recording.silence')
  const [offers] = useSetting<boolean>('calls.notice')
  const notice = useNotice()
  const heard = useRef(false)
  useEvent(callsContract, 'question', (now) => { heard.current = true; setQ(now) })
  useEvent(callsContract, 'failed', (f) => startFailed(Object.assign(new Error(f.message), { code: f.code })))
  // the window may have opened after the question
  useEffect(() => { calls.state().then((s) => { if (!heard.current) setQ(s.question) }, () => undefined) }, [])
  if (!q || idle !== (q.kind === 'record')) return null
  const { kind, app, meeting } = q
  const where = meeting?.service ?? (BROWSERS.includes(app) ? t('calls.browser', { app }) : app)
  const answer = (yes: boolean) => () => { setQ(null); calls.answer({ kind, app, yes }).catch(startFailed) }
  const silence = () => { setQ(null); calls.silence({ app: app as CallApp }).then(() => toast(t('calls.silenced.done', { app })), startFailed) }
  const told = kind === 'record' && offers
  return (
    <aside aria-label={t(`calls.${kind}.label`)} className="fixed top-12 right-4 z-30 w-[min(320px,calc(100vw-32px))] rounded-2xl border border-line bg-elevated p-3 shadow-pop">
      <div className="flex items-start gap-2.5"><PhoneCall size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden /><div className="flex-1"><p className="text-[13px] font-medium">{t(`calls.${kind}`, { app: where })}</p>{meeting?.title && <p className="mt-0.5 line-clamp-2 text-[12px] break-words">{meeting.title}</p>}<p className="mt-0.5 text-[12px] text-ink-2">{t(q.setup ? 'calls.card.setup' : `calls.${kind}.body`, { n: minutes })}</p>{told && notice.added && <p className="mt-0.5 text-[12px] text-ink-2">{t('privacy.consent.added', { sentence: notice.added })}</p>}</div><IconButton icon={X} size={14} label={t('common.close')} onClick={answer(false)} /></div>
      <div className="mt-2.5 flex flex-wrap justify-end gap-2">{(kind === 'record' || kind === 'mine') && <Button size="sm" variant="ghost" className="mr-auto" onClick={silence}>{t('calls.never.app', { app })}</Button>}{told && <Button size="sm" onClick={() => void copyText(notice.text)}>{t('rec.tell.copy')}</Button>}<Button size="sm" onClick={answer(false)}>{t(`calls.${kind}.no`)}</Button><Button size="sm" variant="primary" onClick={answer(true)}>{t(`calls.${kind}.yes`)}</Button></div>
    </aside>
  )
}

/** When recordings begin and end without the person thinking of it. */
export function CallSettings() {
  const { t } = useT()
  const [wanted, setWatch] = useSetting<boolean>('calls.watch')
  const [whileOff, setWhileOff] = useSetting<boolean>('calls.whileOff')
  const [on] = useSetting<boolean>('recording.enabled')
  const [ask, setAsk] = useSetting<boolean>('calls.ask')
  const [silenced, setSilenced] = useSetting<string[]>('calls.silenced')
  const [offers, setOffers] = useSetting<boolean>('calls.notice')
  const [stop, setStop] = useSetting<boolean>('calls.stop')
  const [silence, setSilence] = useSetting<number>('recording.silence')
  const [remind, setRemind] = useSetting<boolean>('recording.remind')
  const [blind, setBlind] = useState(false)
  useEvent(callsContract, 'blind', setBlind)
  /** this Mac cannot tell, whatever is chosen */
  const [never, setNever] = useState(false)
  useEffect(() => { calls.state().then((s) => { setBlind(s.blind); setNever(!!s.never) }, () => undefined) }, [])
  const watch = wanted && !never
  const minutes = [0, 5, 10, 20, 30, 60]
  return (
    <Section title={t('calls.title')}>
      <Row label={t('calls.watch')} hint={t(never ? 'calls.mac.old' : 'calls.watch.hint')}><Switch label={t('calls.watch')} checked={watch} disabled={never} onChange={setWatch} /></Row>
      {watch && blind && <p role="status" className="px-4 py-2.5 text-[12px] text-ink-2">{t('calls.blind')}</p>}
      {watch && <Row label={t('calls.ask')} hint={t('calls.ask.hint')}><Switch label={t('calls.ask')} checked={ask} onChange={setAsk} /></Row>}
      {watch && ask && !on && <Row label={t('calls.whileOff')} hint={t('calls.whileOff.hint')}><Switch label={t('calls.whileOff')} checked={whileOff} onChange={setWhileOff} /></Row>}
      {watch && ask && <Row label={t('calls.silenced')} hint={t('calls.silenced.hint')}><MultiSelect className="max-w-60 max-[860px]:max-w-32 *:truncate" label={t('calls.silenced')} none={t('calls.silenced.none')} value={silenced} onChange={setSilenced} options={(isMac() ? MAC_CALL_APPS : CALL_APPS).map((app) => ({ value: app, label: app }))} /></Row>}
      {watch && ask && <Row label={t('calls.notice')} hint={t('calls.notice.hint')}><Switch label={t('calls.notice')} checked={!!offers} onChange={setOffers} /></Row>}
      {watch && <Row label={t('calls.stop')}><Switch label={t('calls.stop')} checked={stop} onChange={setStop} /></Row>}
      <Row label={t('calls.silence')} hint={t('calls.silence.hint')}><Select label={t('calls.silence')} value={String(silence)} onChange={(v) => setSilence(Number(v))} options={minutes.map((n) => ({ value: String(n), label: n ? t('calls.minutes', { n }) : t('calls.never') }))} /></Row>
      <Row label={t('calls.remind')} hint={t('calls.remind.hint')}><Switch label={t('calls.remind')} checked={remind} onChange={setRemind} /></Row>
    </Section>
  )
}
