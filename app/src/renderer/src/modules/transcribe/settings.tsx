import { useEffect, useState } from 'react'
import { Check, Trash2, X } from 'lucide-react'
import { LANGUAGES, languagesOf, takesSeveral, transcribeContract, type Engine, type ModelId, type ModelState, type SpeechStatus } from '@shared/contracts/transcribe'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { modelIn, wordsIn } from '../../core/fits'
import { useSavedOnLeave } from '../notes/saved-on-leave'
import { problemText } from '../recording/live'
import { Button, confirm, IconButton, Input, MultiSelect, Row, Section, Select, Spinner, Switch, Textarea, toast, toastError } from '../../ui'
import { useWeakKeys, WeakKeys } from '../privacy/weak-keys'

const speech = client(transcribeContract)
type Auto = NonNullable<SpeechStatus['auto']>['state']
/** The app's choice, while it is the one that counts. */
const autoOf = ({ auto, model }: SpeechStatus): Auto | null => (auto?.model === model ? auto.state : null)
const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`

function ModelRow({ model, chosen, auto, lighter, onUse }: { model: ModelState; chosen: boolean; /** what the app is doing about it, when it was the app that chose it */ auto: Auto | null; /** it takes the place of one that is too slow here */ lighter: boolean; onUse: () => void }) {
  const { t } = useT()
  const { id, bytes, state, done } = model, name = t(`speech.model.${id}`), size = megabytes(bytes)
  /** not coming now, but it will by itself */
  const held = state === 'absent' && (auto === 'waiting' || auto === 'full') ? auto : null
  const get = () => { speech.download({ id }).then(async () => { if ((await speech.status()).models.find((m) => m.id === id)?.state === 'ready') toast(t('speech.model.saved')) }).catch(toastError) }
  const remove = async () => { if (await confirm({ title: t('speech.model.remove.title'), body: t('speech.model.remove.body', { size }), confirm: t('common.delete'), danger: true })) speech.removeModel({ id }).catch(toastError) }
  return (
    <div role="group" aria-label={name} className="px-4 py-2.5">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <div className="min-w-0"><p className="flex flex-wrap items-center gap-x-1.5 text-[13px] font-medium">{name} <span className="font-normal text-ink-3">{size}</span>{auto && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">{t('speech.auto.picked')}</span>}</p><p className="mt-0.5 text-[12px] text-ink-2">{t(`speech.model.${id}.hint`)}</p></div>
        <div className="flex shrink-0 items-center gap-1.5">
          {chosen && state === 'ready' && <span className="flex items-center gap-1 text-[12px] text-ink-2"><Check size={14} aria-hidden />{t('speech.model.used')}</span>}
          {!chosen && state === 'ready' && <Button size="sm" onClick={onUse}>{t('speech.model.use')}</Button>}
          {state === 'ready' && <IconButton icon={Trash2} label={t('speech.model.remove')} onClick={() => void remove()} />}
          {state === 'absent' && !held && <Button size="sm" variant={chosen ? 'primary' : 'soft'} onClick={() => { onUse(); get() }}>{t('speech.model.get')}</Button>}
          {(state === 'downloading' || held) && <IconButton icon={X} label={t('common.cancel')} onClick={() => { speech.cancelDownload({ id }).catch(toastError) }} />}
        </div>
      </div>
      {state === 'downloading' && <Progress model={model} />}
      {lighter && <p role="status" className="mt-1 text-[12px] text-ink-2">{t('speech.auto.lighter')}</p>}
      {held && <p role="status" className="mt-1 text-[12px] text-ink-2">{t(`speech.auto.${held}`)}</p>}
    </div>
  )
}
function Progress({ model: { id, bytes, done } }: { model: ModelState }) {
  const { t } = useT()
  return (
    <div className="mt-2">
      <div role="progressbar" aria-label={t(`speech.model.${id}`)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(done / bytes * 100)} className="h-1.5 overflow-hidden rounded-full bg-fill"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${done / bytes * 100}%` }} /></div>
      <p className="mt-1 text-[12px] text-ink-3">{t('speech.model.progress', { done: megabytes(done), size: megabytes(bytes) })}</p>
    </div>
  )
}

function useSpeechStatus(): SpeechStatus | null {
  const [status, setStatus] = useState<SpeechStatus | null>(null)
  useEffect(() => { speech.status().then(setStatus, toastError) }, [])
  useEvent(transcribeContract, 'changed', setStatus)
  return status
}
function Models({ status }: { status: SpeechStatus }) {
  const [, setModel] = useSetting<ModelId>('speech.model')
  const auto = autoOf(status), next = auto && status.auto!.next, picked = next ?? status.model
  return <>{status.models.map((m) => <ModelRow key={m.id} model={m} chosen={m.id === status.model} auto={m.id === picked ? auto : null} lighter={m.id === next} onUse={() => setModel(m.id)} />)}</>
}

/** Under a note that was recorded: the model the person chose is too slow here, and which one to use instead. Told until they answer, once. */
export function SlowModel() {
  const { t } = useT()
  const status = useSpeechStatus()
  const [, setModel] = useSetting<ModelId>('speech.model')
  const [, setBehind] = useSetting<{ model: ModelId; told: boolean } | null>('speech.behind')
  if (!status?.suggested) return null
  const { model, suggested: id } = status, name = t(`speech.model.${id}`)
  const use = () => { setModel(id).then(() => speech.download({ id })).catch(toastError) }
  return (
    <div role="note" className="flex max-w-md items-center gap-2 rounded-xl border border-line bg-elevated py-1.5 pr-1.5 pl-3 text-[12px] shadow-pop">
      <span className="flex-1">{t('speech.behind', { now: t(`speech.model.${model}`), name })}</span>
      <Button size="sm" className="shrink-0" onClick={use}>{t('speech.behind.use', { name })}</Button>
      <IconButton icon={X} size={14} label={t('common.close')} onClick={() => { setBehind({ model, told: true }).catch(toastError) }} />
    </div>
  )
}

/** For the first steps: says what the app chose and how far it is. Whoever wants another one finds them all behind a button. */
export function SpeechStart() {
  const { t } = useT()
  const status = useSpeechStatus()
  const [all, setAll] = useState(false)
  // set up already, or not something that a model would solve
  if (!status || status.engine !== 'local' || status.gap === 'speech_missing') return null
  const auto = autoOf(status), model = status.models.find((m) => m.id === ((auto && status.auto!.next) ?? status.model))!
  if (!auto && !status.gap) return null
  const say = model.state === 'ready' ? 'ready' : model.state === 'downloading' ? 'getting' : auto === 'over' || !auto ? 'none' : auto
  return (
    <Section title={t('speech.title')}>
      <div className="px-4 py-3">
        <div className="flex items-center justify-between gap-4">
          <p role="status" className="min-w-0 text-[13px]">{t(`speech.auto.${say}`, { name: t(`speech.model.${model.id}`) })}</p>
          <Button size="sm" variant="ghost" className="shrink-0" aria-expanded={all} onClick={() => setAll(!all)}>{t(all ? 'common.close' : 'speech.auto.change')}</Button>
        </div>
        {!all && model.state === 'downloading' && <Progress model={model} />}
      </div>
      {all && <Models status={status} />}
    </Section>
  )
}

function KeyRow({ engine, saved }: { engine: 'openai' | 'deepgram'; saved: boolean }) {
  const { t } = useT()
  const [key, setKey] = useState('')
  const weak = useWeakKeys()
  const save = (value: string | null) => { speech.setKey({ engine, key: value }).then(() => setKey(''), toastError) }
  return (
    <form className="px-4 py-3" onSubmit={(e) => { e.preventDefault(); if (key.trim()) save(key) }}>
      <p className="text-[13px] font-medium">{t('speech.key')}</p>
      <p className="mt-0.5 text-[12px] text-ink-2">{t(`speech.key.${saved ? 'saved' : 'none'}${weak ? '.weak' : ''}`)}{engine === 'openai' && ` ${t('speech.key.bound')}`}</p>
      <div className="mt-2 flex gap-2">
        <Input type="password" autoComplete="off" spellCheck={false} aria-label={t('speech.key')} placeholder={saved ? '••••••••••••' : t('speech.key.new')} value={key} onChange={(e) => setKey(e.target.value)} />
        {saved && !key ? <Button type="button" onClick={() => save(null)}>{t('speech.key.forget')}</Button> : <Button type="submit" disabled={!key.trim()}>{t('speech.key.save')}</Button>}
      </div>
      <WeakKeys className="mt-2" />
    </form>
  )
}

/**
 * Text kept when the person leaves the field. With `fits`, quitting while in it keeps what that takes from it.
 * The address has none: half of one can be the whole address of someone else, and sound would go there.
 */
function TextRow({ label, setting, fits }: { label: string; setting: string; fits?: (typed: string) => string | undefined }) {
  const [saved, save] = useSetting<string>(setting)
  const [text, setText] = useState(saved)
  const field = useSavedOnLeave<string>(`setting:${setting}`, save)
  const type = (next: string) => {
    setText(next)
    const value = fits?.(next)
    field.hold(value === saved ? undefined : value)
  }
  return <div className="px-4 py-3"><p className="mb-2 text-[13px] font-medium">{label}</p><Input aria-label={label} spellCheck={false} value={text} onChange={(e) => type(e.target.value)} onBlur={() => { if (text.trim() && text !== saved) field.keep(text.trim()); else setText(saved) }} /></div>
}
function Words() {
  const { t } = useT()
  const [saved, save] = useSetting<string[]>('speech.words')
  const [text, setText] = useState(saved.join('\n'))
  const field = useSavedOnLeave<string[]>('setting:speech.words', save)
  const changed = (words: string[]) => (words.join('\n') !== saved.join('\n') ? words : undefined)
  const keep = () => {
    const words = wordsIn(text)
    setText(words.join('\n'))
    field.keep(changed(words))
  }
  return <div className="px-4 py-3"><p className="text-[13px] font-medium">{t('speech.words')}</p><p className="mt-0.5 mb-2 text-[12px] text-ink-2">{t('speech.words.hint')}</p><Textarea aria-label={t('speech.words')} rows={4} value={text} onChange={(e) => { setText(e.target.value); field.hold(changed(wordsIn(e.target.value))) }} onBlur={keep} /></div>
}

function Trial({ ready }: { ready: boolean }) {
  const { t } = useT()
  const [state, setState] = useState<'off' | 'starting' | 'on' | 'ending' | 'done'>('off')
  const [lines, setLines] = useState<Map<string, string>>(new Map())
  const [problem, setProblem] = useState<string | null>(null)
  useEvent(transcribeContract, 'testHeard', ({ key, text }) => setLines((all) => { const next = new Map(all); if (text) next.set(key, text); else next.delete(key); return next }))
  useEvent(transcribeContract, 'testProblem', (p) => setProblem(p?.code ?? null))
  useEvent(transcribeContract, 'testEnded', () => setState((s) => s === 'off' ? s : 'done'))
  useEffect(() => () => { void speech.test({ on: false }) }, [])
  const on = state === 'on' || state === 'ending'
  const toggle = async () => {
    try {
      if (state === 'on') { setState('ending'); await speech.test({ on: false }); return }
      setLines(new Map()); setProblem(null); setState('starting')
      await speech.test({ on: true })
      setState('on')
    } catch (e) { setState('off'); toastError(e) }
  }
  return (
    <Section title={t('speech.test.title')} description={t('speech.test.body')}>
      <div className="space-y-3 px-4 py-3">
        {(on || state === 'done') && (
          <div aria-live="polite" className="min-h-10 text-[13px] leading-5">
            {[...lines].map(([key, text]) => <p key={key}>{text}</p>)}
            {!lines.size && <p className="text-ink-2">{t(on ? 'speech.test.listening' : 'speech.test.nothing')}</p>}
            {problem && <p role="alert" className="text-danger">{problemText(problem)}</p>}
          </div>
        )}
        <div className="flex items-center justify-end gap-3">{state === 'ending' && <Spinner />}<Button disabled={!ready || state === 'starting' || state === 'ending'} onClick={() => void toggle()}>{t(on ? 'speech.test.stop' : 'speech.test')}</Button></div>
      </div>
    </Section>
  )
}

export function SpeechSettings() {
  const { t, lang } = useT()
  const status = useSpeechStatus()
  const [engine, setEngine] = useSetting<Engine>('speech.engine')
  const [gpu, setGpu] = useSetting<boolean>('speech.gpu')
  const [room, setRoom] = useSetting<boolean>('speech.room')
  const [language, setLanguage] = useSetting<string>('speech.language')
  const [address] = useSetting<string>('speech.addressModel')
  const names = new Intl.DisplayNames(lang, { type: 'language' })
  const spoken = LANGUAGES.map((value) => ({ value, label: names.of(value)!.replace(/^./, (c) => c.toUpperCase()) }))
  const expected = languagesOf(language)
  const several = expected.length < 2 ? null : !takesSeveral(engine, address) ? `one.${engine}` : engine
  if (!status) return null
  return (
    <>
      <Section title={t('speech.engine')} description={t(engine === 'local' && autoOf(status) ? 'speech.auto.body' : `speech.${engine}.body`)}>
        <Row label={t('speech.engine')} hint={t('speech.engine.hint')}><Select className="max-w-64 max-[860px]:max-w-32 *:truncate" label={t('speech.engine')} value={engine} onChange={setEngine} options={(['local', 'openai', 'deepgram'] as const).map((value) => ({ value, label: t(`speech.engine.${value}`) }))} /></Row>
        {engine === 'local' && <Models status={status} />}
        {engine === 'local' && <Row label={t('speech.gpu')} hint={t('speech.gpu.hint')}><Switch label={t('speech.gpu')} checked={gpu} onChange={setGpu} /></Row>}
        {engine === 'openai' && <><TextRow label={t('speech.address')} setting="speech.address" /><TextRow label={t('speech.addressModel')} setting="speech.addressModel" fits={modelIn} /></>}
        {engine !== 'local' && <KeyRow key={engine} engine={engine} saved={status.keys[engine]} />}
        {engine === 'deepgram' && <Row label={t('speech.room')} hint={t('speech.room.hint')}><Switch label={t('speech.room')} checked={room} onChange={setRoom} /></Row>}
        {status.gap && status.gap !== 'speech_no_model' && status.gap !== 'speech_key' && <p role="alert" className="px-4 py-2.5 text-[12px] text-danger">{t(`error.${status.gap}`)}</p>}
      </Section>
      <Section title={t('speech.understanding')}>
        <Row label={t('speech.language')} hint={t('speech.language.hint')}><MultiSelect className="max-w-60 max-[860px]:max-w-32 *:truncate" label={t('speech.language')} none={t('speech.language.auto')} value={expected} onChange={(all) => setLanguage(LANGUAGES.filter((l) => all.includes(l)).join(',') || 'auto')} options={spoken} /></Row>
        {several && <p role="status" className="px-4 py-2.5 text-[12px] text-ink-2">{t(`speech.language.${several}`)}</p>}
        <Words />
      </Section>
      <Trial ready={status.gap === null} />
    </>
  )
}
