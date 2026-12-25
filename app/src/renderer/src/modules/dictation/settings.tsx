import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Copy, Mic, Square, Trash2, X } from 'lucide-react'
import { dictationContract, MAX_REPLACEMENTS, MAX_TERMS, type DictationMode, type DictationStatus, type DictationStyle, type MacAccess, type OverlayView, type Replacement } from '@shared/contracts/dictation'
import { shortcutsContract } from '@shared/contracts/shortcuts'
import { transcribeContract, type SpeechStatus } from '@shared/contracts/transcribe'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { keyLabel } from '../../core/platform'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, confirm, IconButton, Input, Row, Section, Select, Switch, Textarea, toast, toastError } from '../../ui'
import { missing } from './missing'

const dictation = client(dictationContract)
const shortcuts = client(shortcutsContract)
const speech = client(transcribeContract)

const Note = ({ children }: { children: string }) => <p role="note" className="px-4 py-2.5 text-[12px] text-warning">{children}</p>

/** Like `Row`, but the controls drop below the text in a narrow window instead of squeezing it. */
function WideRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5">
      <div className="min-w-48 flex-1"><p className="text-[13px] font-medium">{label}</p><p className="mt-0.5 text-[12px] text-ink-2">{hint}</p></div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

/** Why dictation cannot hear yet, with the button that solves it. It follows a download as it goes. */
function Needs({ status }: { status: SpeechStatus }) {
  const { t } = useT()
  const now = missing(status)
  if (!now) return null
  const act = now.act === 'download' ? () => { speech.download({ id: status.model }).catch(toastError) } : () => go('/settings/speech')
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5">
      <p role="status" className={`min-w-48 flex-1 text-[12px] ${now.say === 'getting' ? 'text-ink-2' : 'text-warning'}`}>{t(`dictation.needs.${now.say}`, { done: now.done, size: now.size })}</p>
      {now.act && <Button size="sm" variant="primary" onClick={act}>{t(now.act === 'download' ? 'dictation.needs.download.do' : 'dictation.needs.open')}</Button>}
    </div>
  )
}

function General({ status, voice }: { status: DictationStatus | undefined; voice: SpeechStatus | undefined }) {
  const { t } = useT()
  const [enabled, setEnabled] = useSetting<boolean>('dictation.enabled')
  const [mode, setMode] = useSetting<DictationMode>('dictation.mode')
  const hold = status?.holdSupported ?? true
  // the transcription feature's own choice: the person has to know whether their voice leaves the computer
  const [engine = 'local'] = useSetting<'local' | 'openai' | 'deepgram'>('speech.engine')
  const [address = ''] = useSetting<string>('speech.address')
  const service = engine === 'deepgram' ? 'Deepgram' : URL.canParse(address) ? new URL(address).host : address
  // the system refuses a combination another program holds; without saying so, dictation would just seem broken
  const offered = useQuery('dictation.shortcut', () => shortcuts.list())
  useEvent(shortcutsContract, 'changed', offered.reload)
  const taken = enabled ? offered.data?.find((s) => s.id === 'dictate' && s.state === 'taken') : undefined
  const system = !status ? null : status.platform === 'win32' ? 'dictation.system.windows' : status.platform === 'darwin' ? 'dictation.system.mac'
    : window.acai.wayland ? 'dictation.system.linuxWayland' : status.pasting === 'keys' ? 'dictation.system.linux' : 'dictation.system.linuxCopy'
  return (
    <Section title={t('dictation.general')} description={t('dictation.about')}>
      <Row label={t('dictation.enabled')} hint={t('dictation.enabled.hint')}><Switch label={t('dictation.enabled')} checked={!!enabled} onChange={setEnabled} /></Row>
      {enabled && (
        <WideRow label={t('dictation.keys')} hint={t(window.acai.wayland ? 'dictation.keys.wayland' : 'dictation.keys.hint')}>
          {status?.keys ? <kbd className="rounded-md border border-line bg-fill px-1.5 py-0.5 font-sans text-[12px] whitespace-nowrap text-ink-2">{keyLabel(status.keys)}</kbd> : <span className="text-[12px] text-ink-3">{t('dictation.keys.none')}</span>}
          <Button size="sm" onClick={() => go('/settings/shortcuts')}>{t('dictation.keys.change')}</Button>
        </WideRow>
      )}
      {taken && <Note>{taken.by ? t('shortcuts.usedBy', { by: t(taken.by) }) : t('dictation.keys.taken')}</Note>}
      <WideRow label={t('dictation.mode')} hint={t(hold && mode === 'hold' ? 'dictation.mode.hold.hint' : 'dictation.mode.toggle.hint')}>
        {hold
          ? <Select label={t('dictation.mode')} value={mode ?? 'hold'} onChange={setMode} options={[{ value: 'hold', label: t('dictation.mode.hold') }, { value: 'toggle', label: t('dictation.mode.toggle') }]} />
          : <span className="text-[13px] text-ink-2">{t('dictation.mode.toggle')}</span>}
      </WideRow>
      <Row label={t('dictation.voice')} hint={engine === 'local' ? t('dictation.voice.local') : t('dictation.voice.sent', { service })} />
      {system && <Row label={t('dictation.system')} hint={t(system)} />}
      {enabled && status?.mac && <MacPermissions mac={status.mac} />}
      {status?.transcription === 'missing' && <Note>{t('dictation.say.no_transcription')}</Note>}
      {status?.transcription === 'not_ready' && voice && <Needs status={voice} />}
    </Section>
  )
}

/** What macOS has to allow, and the way to each page of its settings. */
function MacPermissions({ mac }: { mac: MacAccess }) {
  const { t } = useT()
  const row = (what: 'mic' | 'control' | 'automation', hint: string, state: 'yes' | 'no' | 'asks') => (
    <WideRow key={what} label={t(`dictation.mac.${what}`)} hint={hint}>
      {state === 'no' ? <Button size="sm" onClick={() => { dictation.allow({ what }).catch(toastError) }}>{t('dictation.mac.allow')}</Button> : <span className="text-[12px] text-ink-2">{t(state === 'yes' ? 'dictation.mac.allowed' : 'dictation.mac.asks')}</span>}
    </WideRow>
  )
  // allowed for some programs only is as good as this page can tell, so the way there stays open
  const some = mac.control && mac.controlPage === 'override'
  return (
    <>
      {row('mic', t('dictation.mac.mic.hint'), mac.mic === 'granted' ? 'yes' : mac.mic === 'denied' ? 'no' : 'asks')}
      {row('control', `${t(`dictation.mac.control.${mac.controlPage}`)} ${t('dictation.mac.copies')}`, mac.control && !some ? 'yes' : 'no')}
      {mac.automationDenied && row('automation', t('dictation.mac.automation.hint'), 'no')}
    </>
  )
}

/** Dictates into a box on this page, to check the microphone and the dictionary without typing anywhere else. */
function TryIt({ ready }: { ready: boolean }) {
  const { t } = useT()
  const [text, setText] = useState('')
  const [view, setView] = useState<OverlayView | null>(null)
  useEvent(dictationContract, 'view', setView)
  useEvent(dictationContract, 'tested', ({ text: heard }) => setText((before) => (before ? `${before} ${heard}` : heard)))
  useEffect(() => { void dictation.view().then((first) => setView((v) => v ?? first)) }, [])
  const phase = view?.phase ?? 'idle'
  const listening = phase === 'listening'
  return (
    <Section title={t('dictation.try')} description={t('dictation.try.hint')}>
      <div className="space-y-2 p-3">
        <Textarea aria-label={t('dictation.try.box')} placeholder={t('dictation.try.placeholder')} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex items-center gap-2">
          {listening
            ? <Button size="sm" variant="primary" icon={Square} onClick={() => void dictation.stop().catch(toastError)}>{t('dictation.finish')}</Button>
            : <Button size="sm" variant="primary" icon={Mic} disabled={phase === 'transcribing' || !ready} onClick={() => void dictation.start({ target: 'test' }).catch(toastError)}>{t('dictation.try.start')}</Button>}
          {(listening || phase === 'transcribing') && <Button size="sm" variant="ghost" onClick={() => void dictation.cancel().catch(toastError)}>{t('common.cancel')}</Button>}
          <span role="status" className="min-w-0 text-[12px] text-ink-2">
            {listening ? t('dictation.listening') : phase === 'transcribing' ? t('dictation.transcribing') : view?.target === 'test' && view.message ? t(`dictation.say.${view.message}`) : ''}
          </span>
        </div>
      </div>
    </Section>
  )
}

function Cleanup({ status }: { status: DictationStatus | undefined }) {
  const { t } = useT()
  const [on, setOn] = useSetting<boolean>('dictation.cleanup')
  const [style, setStyle] = useSetting<DictationStyle>('dictation.style')
  return (
    <Section title={t('dictation.cleanup')}>
      <Row label={t('dictation.cleanup.on')} hint={t('dictation.cleanup.hint')}><Switch label={t('dictation.cleanup.on')} checked={!!on} onChange={setOn} /></Row>
      {on && (
        <Row label={t('dictation.style')}>
          <Select label={t('dictation.style')} value={style ?? 'natural'} onChange={setStyle} options={(['natural', 'formal', 'casual'] as const).map((value) => ({ value, label: t(`dictation.style.${value}`) }))} />
        </Row>
      )}
      {on && status && status.cleanup !== 'ready' && <Note>{t('dictation.cleanup.missing')}</Note>}
    </Section>
  )
}

const same = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase()

function Terms() {
  const { t } = useT()
  const [terms = [], setTerms] = useSetting<string[]>('dictation.terms')
  const [word, setWord] = useState('')
  const full = terms.length >= MAX_TERMS
  const add = () => {
    const next = word.trim()
    if (!next || full) return
    if (!terms.some((x) => same(x, next))) setTerms([...terms, next])
    setWord('')
  }
  return (
    <Section title={t('dictation.terms')} description={t('dictation.terms.hint')}>
      <form className="flex gap-2 p-3" onSubmit={(e) => { e.preventDefault(); add() }}>
        <Input aria-label={t('dictation.terms.new')} placeholder={t('dictation.terms.new')} value={word} maxLength={60} onChange={(e) => setWord(e.target.value)} />
        <Button type="submit" disabled={!word.trim() || full}>{t('dictation.add')}</Button>
      </form>
      {terms.length > 0 && (
        <ul aria-label={t('dictation.terms')} className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto p-3">
          {terms.map((term) => (
            <li key={term} className="flex h-7 max-w-full items-center gap-1 rounded-full border border-line pr-1 pl-2.5 text-[12px]">
              <span className="selectable truncate">{term}</span>
              <button type="button" aria-label={t('dictation.remove', { name: term })} className="flex size-5 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-fill hover:text-ink" onClick={() => setTerms(terms.filter((x) => x !== term))}><X size={12} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
      <p className="px-4 py-2 text-[12px] text-ink-3">{t('dictation.count', { n: terms.length, max: MAX_TERMS })}</p>
    </Section>
  )
}

function Replacements() {
  const { t } = useT()
  const [list = [], setList] = useSetting<Replacement[]>('dictation.replacements')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const full = list.length >= MAX_REPLACEMENTS && !list.some((r) => same(r.from, from.trim()))
  const add = () => {
    if (!from.trim() || !to.trim() || full) return
    // the same phrase twice: the new text replaces the old one
    setList([...list.filter((r) => !same(r.from, from.trim())), { from: from.trim(), to: to.trim() }])
    setFrom('')
    setTo('')
  }
  return (
    <Section title={t('dictation.replacements')} description={t('dictation.replacements.hint')}>
      <form className="flex flex-wrap gap-2 p-3" onSubmit={(e) => { e.preventDefault(); add() }}>
        <Input className="min-w-32 flex-1" aria-label={t('dictation.replacements.from')} placeholder={t('dictation.replacements.from')} value={from} maxLength={100} onChange={(e) => setFrom(e.target.value)} />
        <Input className="min-w-32 flex-1" aria-label={t('dictation.replacements.to')} placeholder={t('dictation.replacements.to')} value={to} maxLength={1000} onChange={(e) => setTo(e.target.value)} />
        <Button type="submit" disabled={!from.trim() || !to.trim() || full}>{t('dictation.add')}</Button>
      </form>
      {list.length > 0 && (
        <ul aria-label={t('dictation.replacements')} className="max-h-64 divide-y divide-line overflow-y-auto">
          {list.map((r) => (
            <li key={r.from} className="flex items-center gap-2 py-1.5 pr-3 pl-4 text-[13px]">
              <span className="selectable line-clamp-3 min-w-0 flex-1 break-words">{r.from}</span>
              <ArrowRight size={13} className="shrink-0 text-ink-3" aria-label={t('dictation.replacements.becomes')} />
              <span className="selectable line-clamp-3 min-w-0 flex-1 break-words">{r.to}</span>
              <IconButton icon={X} label={t('dictation.remove', { name: r.from })} onClick={() => setList(list.filter((x) => x.from !== r.from))} />
            </li>
          ))}
        </ul>
      )}
      <p className="px-4 py-2 text-[12px] text-ink-3">{t('dictation.count', { n: list.length, max: MAX_REPLACEMENTS })}</p>
    </Section>
  )
}

const PAGE = 20

function History() {
  const { t, lang } = useT()
  const [keep, setKeep] = useSetting<boolean>('dictation.history')
  const q = useQuery('dictation.history', () => dictation.history())
  const [shown, setShown] = useState(PAGE)
  useEvent(dictationContract, 'history', q.reload)
  const entries = q.data ?? []
  const clear = async () => {
    if (await confirm({ title: t('dictation.history.clear.title'), body: t('dictation.history.clear.body'), confirm: t('dictation.history.clear'), danger: true })) await dictation.clear().catch(toastError)
  }
  return (
    <Section title={t('dictation.history')} description={t('dictation.history.hint')}>
      <Row label={t('dictation.history.keep')} hint={t(keep === false ? 'dictation.history.off' : 'dictation.history.keep.hint')}><Switch label={t('dictation.history.keep')} checked={keep !== false} onChange={setKeep} /></Row>
      {q.error && <Note>{(q.error as { code?: string }).code === 'dictation_locked' ? t('error.dictation_locked') : q.error.message}</Note>}
      {q.data && !entries.length && <p className="px-4 py-3 text-[12px] text-ink-3">{t('dictation.history.empty')}</p>}
      {entries.length > 0 && (
        <ul aria-label={t('dictation.history')} className="divide-y divide-line">
          {entries.slice(0, shown).map((entry) => (
            <li key={entry.id} className="flex items-start gap-1 py-2 pr-3 pl-4">
              <div className="min-w-0 flex-1">
                <p className="selectable line-clamp-4 text-[13px] break-words whitespace-pre-wrap">{entry.text}</p>
                <p className="mt-0.5 text-[11px] text-ink-3">{new Date(entry.createdAt).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })} · {t('dictation.seconds', { n: Math.max(1, Math.round(entry.durationMs / 1000)) })}</p>
              </div>
              <IconButton icon={Copy} label={t('common.copy')} onClick={() => void dictation.copy({ id: entry.id }).then(() => toast(t('common.copied')), toastError)} />
              <IconButton icon={Trash2} label={t('common.delete')} onClick={() => void dictation.remove({ id: entry.id }).catch(toastError)} />
            </li>
          ))}
        </ul>
      )}
      {entries.length > 0 && (
        <div className="flex justify-between gap-2 p-3">
          {entries.length > shown ? <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)}>{t('dictation.history.more')}</Button> : <span />}
          <Button size="sm" variant="danger" onClick={() => void clear()}>{t('dictation.history.clear')}</Button>
        </div>
      )}
    </Section>
  )
}

export function DictationSettings() {
  const [enabled] = useSetting<boolean>('dictation.enabled')
  const status = useQuery('dictation.status', () => dictation.status())
  const reload = status.reload
  useEffect(() => { reload() }, [enabled, reload])
  useEvent(shortcutsContract, 'changed', reload)
  // the person comes back from the settings of the system
  useEffect(() => { window.addEventListener('focus', reload); return () => window.removeEventListener('focus', reload) }, [reload])
  const voice = useQuery('dictation.voice', () => speech.status())
  useEvent(transcribeContract, 'changed', () => { voice.reload(); reload() })
  return (
    <>
      <General status={status.data} voice={voice.data} />
      {enabled && <TryIt ready={status.data?.transcription === 'ready'} />}
      <Cleanup status={status.data} />
      <Terms />
      <Replacements />
      <History />
    </>
  )
}
