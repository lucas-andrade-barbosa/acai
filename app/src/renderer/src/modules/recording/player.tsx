import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { attachmentUrl } from '@shared/contracts/attachments'
import { recordingContract } from '@shared/contracts/recording'
import { clock } from '@shared/transcript'
import { useEvent } from '../../core/api'
import { t as text, useT } from '../../core/i18n'
import { IconButton, toast, toastError } from '../../ui'
import { recording } from './live'
import { Playback, type Shown } from './playback'

export interface PlayerState extends Shown {
  /** the last recorded moment that can be heard; 0 when no sound was kept */
  length: number
  play(ms?: number): void
  pause(): void
  seek(ms: number): void
  faster(): void
}

/** The sound kept with a note, and what is being heard of it. */
export function usePlayer(noteId: string): PlayerState {
  const [shown, show] = useState<Shown>({ at: 0, on: false, playing: false, speed: 1 })
  const [length, setLength] = useState(0)
  const playback = useMemo(() => new Playback(new Audio(), attachmentUrl, show, () => toast(text('sound.failed'), { tone: 'error' })), [])
  const asked = useRef(noteId)
  useEffect(() => playback.open(), [playback])
  const load = useCallback(() => {
    asked.current = noteId
    recording.sound({ noteId }).then((parts) => {
      if (asked.current !== noteId) return
      const last = parts.at(-1)
      playback.use(parts)
      setLength(last ? last.startMs + last.ms : 0)
    }, toastError)
  }, [noteId, playback])
  useEffect(() => { load(); return () => { playback.use([]); setLength(0) } }, [load, playback])
  useEvent(recordingContract, 'soundChanged', (e) => { if (e.noteId === noteId) load() })
  // two sounds at once help nobody, and the microphone would hear this one
  useEvent(recordingContract, 'changed', (r) => { if (r.state === 'starting' || r.state === 'recording') playback.stop() })
  useEvent(recordingContract, 'stopPlaying', () => playback.stop())
  // these stay the same while it plays, so that thousands of lines are not drawn again
  const orders = useMemo(() => ({ play: (ms?: number) => playback.play(ms), pause: () => playback.stop(), seek: (ms: number) => playback.seek(ms), faster: () => playback.faster() }), [playback])
  return { ...shown, length, ...orders }
}

export function Player({ player: p }: { player: PlayerState }) {
  const { t } = useT()
  return (
    <div role="group" aria-label={t('sound.label')} className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2">
      <IconButton icon={p.playing ? Pause : Play} label={t(p.playing ? 'sound.pause' : 'sound.play')} onClick={() => { if (p.playing) p.pause(); else p.play() }} />
      <input type="range" min={0} max={Math.floor(p.length)} step={1000} value={Math.min(p.at, p.length)} aria-label={t('sound.position')} aria-valuetext={clock(p.at)}
        onChange={(e) => p.seek(Number(e.target.value))} className="h-4 min-w-0 flex-1 accent-[var(--accent)]" />
      <span className="shrink-0 text-[11px] text-ink-2 tabular-nums">{clock(p.at)} / {clock(p.length)}</span>
      <button type="button" aria-label={`${t('sound.speed')}: ${p.speed}×`} onClick={p.faster} className="h-7 w-11 shrink-0 rounded-lg text-[12px] text-ink-2 tabular-nums hover:bg-fill hover:text-ink">{p.speed}×</button>
    </div>
  )
}
