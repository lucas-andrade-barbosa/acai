/** The small window that listens: it records, and shows what is happening. It never takes the keyboard. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Square, TriangleAlert, X } from 'lucide-react'
import { dictationContract, type OverlayView } from '@shared/contracts/dictation'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { keyLabel } from '../../core/platform'
import { IconButton, Spinner } from '../../ui'
import { failureOf, record, type Recording } from './audio'

const dictation = client(dictationContract)

/** Records while the view says `listening`, and hands the samples over when it says `transcribing`. */
function useRecorder(view: OverlayView | null): void {
  const recording = useRef<{ session: number; promise: Promise<Recording> } | null>(null)
  const { session, phase, fake, microphone } = view ?? { session: 0, phase: 'idle' as const, fake: true, microphone: 'default' }
  useEffect(() => {
    const drop = () => { void recording.current?.promise.then((r) => r.cancel(), () => {}); recording.current = null }
    if (phase === 'listening') {
      if (recording.current?.session === session) return
      drop()
      const promise = record(fake, microphone)
      recording.current = { session, promise }
      promise.catch((e) => { void dictation.failed({ session, reason: failureOf(e) }) })
    } else if (phase === 'transcribing') {
      const current = recording.current?.session === session ? recording.current : null
      recording.current = null
      // stopped before the window was ready to record: there is nothing to hear
      const samples = current ? current.promise.then((r) => r.stop()) : Promise.resolve(new Int16Array())
      samples.then((pcm) => dictation.submit({ session, pcm })).catch((e) => dictation.failed({ session, reason: failureOf(e) }))
    } else drop()
  }, [session, phase, fake, microphone])
  useEffect(() => () => { void recording.current?.promise.then((r) => r.cancel(), () => {}) }, [])
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(timer) }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return <span role="timer" className="shrink-0 text-[13px] tabular-nums text-ink-2">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>
}

export function Overlay() {
  const { t } = useT()
  const [view, setView] = useState<OverlayView | null>(null)
  useEvent(dictationContract, 'view', setView)
  useLayoutEffect(() => { document.body.style.background = 'transparent' }, [])
  useEffect(() => {
    void dictation.view().then((first) => setView((v) => v ?? first))
  }, [])
  useRecorder(view)
  if (!view || view.phase === 'idle') return null

  const { phase, message } = view
  const busy = phase === 'listening' || phase === 'transcribing'
  const title = phase === 'listening' ? t('dictation.listening') : phase === 'transcribing' ? t('dictation.transcribing') : null
  const hint = phase === 'transcribing' ? t('dictation.hint.cancel')
    : view.mode === 'hold' ? t('dictation.hint.hold')
      : view.target === 'paste' && view.keys ? t('dictation.hint.toggle', { keys: keyLabel(view.keys) }) : t('dictation.hint.button')
  return (
    <div className="flex h-full items-center gap-3 overflow-hidden rounded-2xl border border-line-strong bg-elevated pr-2 pl-4">
      <span aria-hidden className="flex w-4 shrink-0 justify-center">
        {phase === 'listening' ? <span className="size-2.5 animate-pulse rounded-full bg-rec" />
          : phase === 'transcribing' ? <Spinner size={14} />
            : phase === 'done' ? <Check size={16} className="text-success" /> : <TriangleAlert size={16} className="text-warning" />}
      </span>
      <div role="status" className="min-w-0 flex-1">
        {title ? <><p className="truncate text-[13px] font-medium">{title}</p><p className="truncate text-[12px] text-ink-2">{hint}</p></>
          : <p className="line-clamp-3 text-[12px]/4">{message && t(`dictation.say.${message}`)}</p>}
      </div>
      {phase === 'listening' && view.startedAt !== null && <Elapsed since={view.startedAt} />}
      {phase === 'listening' && <IconButton icon={Square} size={13} label={t('dictation.finish')} onClick={() => void dictation.stop()} />}
      <IconButton icon={X} label={t(busy ? 'dictation.cancel' : 'common.close')} onClick={() => void dictation.cancel()} />
    </div>
  )
}
