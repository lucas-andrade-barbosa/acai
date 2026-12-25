import { useEffect, useState } from 'react'
import { captureContract, CAPTURE_FAULTS, type CaptureFault, type CaptureResult } from '@shared/contracts/capture'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { isMac } from '../../core/platform'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, Row, Section, Select, Switch, toastError } from '../../ui'
import { CallSettings } from './calls'
import { keepSound, problemText, settingsFor } from './live'

const capture = client(captureContract)

function Level({ label, value }: { label: string; value: number }) {
  return <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} className="h-2 w-44 max-[860px]:w-20 overflow-hidden rounded-full bg-fill"><div className="h-full origin-left rounded-full bg-success transition-transform duration-100" style={{ transform: `scaleX(${value})` }} /></div>
}

export function AudioSettings() {
  const { t } = useT()
  const [on, setOn] = useSetting<boolean>('recording.enabled')
  const [microphone, setMicrophone] = useSetting<string>('recording.microphone')
  const [name, setName] = useSetting<string>('recording.microphoneName')
  const [system, setSystem] = useSetting<boolean>('recording.systemSound')
  const [echo, setEcho] = useSetting<boolean>('recording.echoCancellation')
  const [keep, setKeep] = useSetting<boolean>('recording.keepSound')
  const mics = useQuery(on ? 'microphones' : null, () => capture.microphones())
  const [testing, setTesting] = useState(false)
  /** what the last test found; it stays to be read after the test */
  const [found, setFound] = useState<CaptureResult>({ mic: null, system: null })
  const [starting, setStarting] = useState(false)
  const [levels, setLevels] = useState({ mic: 0, system: 0 })
  useEvent(captureContract, 'testLevels', setLevels)
  useEvent(captureContract, 'testFaults', (f) => setFound((was) => ({ ...was, ...f })))
  useEvent(captureContract, 'testEnded', ({ code }) => { setTesting(false); if (code) failed(code) })
  useEffect(() => () => { void capture.test({ on: false }) }, [])

  /** Shown beside the microphone when it is about that, with what to do. */
  function failed(code: string, e?: unknown): void {
    const why = CAPTURE_FAULTS.find((f) => code === `mic_${f}`) as CaptureFault | undefined
    if (why) setFound((was) => ({ ...was, mic: why }))
    else toastError(e ?? Object.assign(new Error(code), { code }))
  }
  const start = async () => {
    setStarting(true)
    setFound({ mic: null, system: null })
    setLevels({ mic: 0, system: 0 })
    try { setFound(await capture.test({ on: true })); setTesting(true) } catch (e) { failed(String((e as { code?: string }).code), e) } finally { setStarting(false) }
  }
  const options = [{ value: 'default', label: t('audio.microphone.system') }, ...(mics.data ?? []).filter((m) => m.id !== 'default' && m.id !== 'communications').map((m) => ({ value: m.id, label: m.label }))]
  // the same microphone has another id after a restart
  const chosen = options.some((o) => o.value === microphone) ? microphone : mics.data?.find((m) => name && m.label === name)?.id ?? microphone
  // a headset that is not connected now stays chosen
  if (mics.data && !options.some((o) => o.value === chosen)) options.push({ value: chosen, label: t('audio.microphone.gone') })
  const change = (run: () => void) => { run(); if (testing) void capture.test({ on: false }) }
  const openSound = found.system ? settingsFor(`system_${found.system}`) : null
  return (
    <>
      <Section title={t('audio.sources')} description={t('audio.microphone.hint')}>
        <Row label={t('audio.on')} hint={t('audio.on.hint')}><Switch label={t('audio.on')} checked={on} onChange={setOn} /></Row>
        <Row label={t('audio.microphone')}><Select className="max-w-60 max-[860px]:max-w-32 *:truncate" label={t('audio.microphone')} value={chosen} onChange={(v) => change(() => { setName(mics.data?.find((m) => m.id === v && v !== 'default')?.label ?? ''); setMicrophone(v) })} options={options} /></Row>
        <Row label={t('audio.computer')} hint={t('audio.computer.hint')}><Switch label={t('audio.computer')} checked={system} onChange={(v) => change(() => setSystem(v))} /></Row>
        <Row label={t('audio.echo')} hint={t('audio.echo.hint')}><Switch label={t('audio.echo')} checked={echo} onChange={(v) => change(() => setEcho(v))} /></Row>
        <Row label={t('sound.keep')} hint={t('sound.keep.hint')}><Switch label={t('sound.keep')} checked={keep} onChange={(v) => void keepSound(v, setKeep)} /></Row>
      </Section>
      <CallSettings />
      <Section title={t('audio.test.title')} description={isMac() ? `${t('audio.test.body')} ${t('audio.mac.ask')}` : t('audio.test.body')}>
        <Row label={t('audio.test.mic')} {...(found.mic ? { hint: problemText(`mic_${found.mic}`) } : found.echoes ? { hint: t('audio.echoes') } : {})}>{found.mic === 'denied' ? <Button size="sm" onClick={() => { capture.openPrivacySettings().catch(toastError) }}>{t('audio.privacy')}</Button> : <Level label={t('audio.test.mic')} value={testing ? levels.mic : 0} />}</Row>
        {system && <Row label={t('audio.test.system')} {...(found.system ? { hint: problemText(`system_${found.system}`) } : {})}>{openSound ? <Button size="sm" onClick={openSound}>{t('audio.privacy')}</Button> : <Level label={t('audio.test.system')} value={testing ? levels.system : 0} />}</Row>}
        <div className="flex justify-end px-4 py-2.5"><Button disabled={starting || !on} onClick={() => { if (testing) capture.test({ on: false }).catch(toastError); else void start() }}>{t(testing ? 'audio.test.stop' : 'audio.test')}</Button></div>
      </Section>
    </>
  )
}
