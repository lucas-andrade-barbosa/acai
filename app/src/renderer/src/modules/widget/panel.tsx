import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, Download, Lock, Minus, Pause, Pin, TriangleAlert } from 'lucide-react'
import { PANEL_LINES } from '@shared/contracts/widget'
import { recordingContract } from '@shared/contracts/recording'
import { newest, readable, sameTurns, turns, type Turn } from '@shared/transcript'
import type { Segment } from '@shared/types'
import { useEvent } from '../../core/api'
import { isAtEnd, useAtEnd } from '../../core/at-end'
import { useT } from '../../core/i18n'
import { cx, IconButton } from '../../ui'
import { isWait, problemText, recording } from '../recording/live'
import { Controls, QuickNote, Time } from './parts'
import { useWidget, widget } from './use-widget'

/** What is said, while the panel is open and the app is not locked. Read again each time it opens; nothing is kept in between. */
function useLines(noteId: string | null, on: boolean): Segment[] {
  const [lines, setLines] = useState<ReadonlyMap<string, Segment>>(new Map())
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!on || !noteId) return setLines(new Map())
    let here = true
    // what arrives while the list is read is newer than the list
    widget.lines().then((saved) => { if (here) setLines((news) => newest(new Map(saved.map((l) => [l.id, l])), news.values(), PANEL_LINES)) }, () => undefined)
    return () => { here = false; setLines(new Map()) }
  }, [noteId, on, again])
  useEvent(recordingContract, 'line', (l) => { if (on && l.noteId === noteId) setLines((now) => newest(now, [l], PANEL_LINES)) })
  useEvent(recordingContract, 'linesRemoved', (e) => { if (e.noteId === noteId) setLines((now) => new Map([...now].filter(([id]) => !e.ids.includes(id)))) })
  useEvent(recordingContract, 'linesRestored', (e) => { if (e.noteId === noteId) setAgain((n) => n + 1) })
  return useMemo(() => readable([...lines.values()]), [lines])
}

function useProblem(on: boolean): string | null {
  const [code, setCode] = useState<string | null>(null)
  useEffect(() => { if (on) recording.state().then((s) => setCode(s.problem?.code ?? null), () => undefined) }, [on])
  useEvent(recordingContract, 'changed', (s) => setCode(s.problem?.code ?? null))
  return code
}

const Bubble = memo(function Bubble({ turn, name }: { turn: Turn; name: string }) {
  const mine = turn.side === 'me'
  return (
    <article aria-label={name} className={cx('flex flex-col', mine ? 'items-end' : 'items-start')}>
      {(turn.speaker || !mine) && <p className="mb-0.5 max-w-[88%] truncate px-2 text-[11px]/4 text-ink-2">{name}</p>}
      <p className={cx('selectable max-w-[88%] rounded-2xl px-3 py-1.5 text-[13px]/[18px] break-words', mine ? 'rounded-br-md bg-accent text-ink-inv' : 'rounded-bl-md bg-tint')}>
        {turn.lines.map((l) => <span key={l.id} className={cx(!l.final && 'opacity-[.77]')}>{l.text} </span>)}
      </p>
    </article>
  )
})

function Transcript({ lines, live }: { lines: Segment[]; live: boolean }) {
  const { t } = useT()
  const list = useRef<HTMLDivElement>(null)
  const [atEnd, setAtEnd] = useState(true)
  const before = useRef<Turn[]>([])
  const said = useMemo(() => (before.current = sameTurns(before.current, turns(lines))), [lines])
  useAtEnd(list, atEnd, said)
  return (
    <div className="relative min-h-0 flex-1">
      {/* every new line read aloud would talk over the meeting: whoever wants to hear one goes to it */}
      <div ref={list} role="log" aria-live="off" aria-label={t('widget.transcript')} tabIndex={0} onScroll={(e) => setAtEnd(isAtEnd(e.currentTarget, 24))}
        className="flex h-full flex-col gap-2 overflow-y-auto px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset">
        {said.map((turn) => <Bubble key={turn.key} turn={turn} name={turn.speaker ?? t(turn.side === 'me' ? 'common.me' : 'transcript.them')} />)}
        {live && <p className={cx('flex items-center gap-2 text-[12px] text-ink-3', said.length ? 'px-1' : 'm-auto')}><span aria-hidden className="size-1.5 animate-pulse rounded-full bg-accent" />{t('widget.listening')}</p>}
      </div>
      {!atEnd && <IconButton icon={ArrowDown} label={t('widget.latest')} onClick={() => setAtEnd(true)} className="!absolute right-3 bottom-2 rounded-full border border-line-strong bg-elevated shadow-pop hover:!bg-elevated" />}
    </div>
  )
}

const Notice = ({ icon: Icon, text, alert }: { icon: typeof Lock; text: string; alert?: boolean }) => (
  <p role={alert ? 'alert' : 'status'} className="flex shrink-0 items-start gap-2 border-b border-line px-3 py-2 text-[12px]/4 text-ink-2"><Icon size={14} className={cx('mt-px shrink-0', alert && 'text-warning')} aria-hidden />{text}</p>
)

/** Beside the icon: what is being said, and in one row what the whole bar offers. */
export function Panel() {
  const { t } = useT()
  const w = useWidget()
  const { view, saved, writing } = w
  const open = !!view && view.panel !== 'closed'
  const lines = useLines(view?.noteId ?? null, open && !view.locked)
  const problem = useProblem(open)
  // left with nothing written: the person went back to the meeting, and the line has no use any more
  const left = useRef(() => {})
  left.current = () => { if (writing && !view?.locked && !w.text.trim()) w.write(false) }
  useEffect(() => { const blur = () => left.current(); window.addEventListener('blur', blur); return () => window.removeEventListener('blur', blur) }, [])
  if (!view) return null
  const paused = view.state === 'paused', pinned = view.panel === 'pinned'
  return (
    <section aria-label={t('widget.panel')} onKeyDown={(e) => { if (e.key === 'Escape' && writing) w.write(false) }} className="flex h-full flex-col overflow-hidden rounded-2xl border border-line-strong bg-bg">
      {view.title && <h1 className="shrink-0 truncate px-3 pt-2.5 text-[12px]/4 font-medium text-ink-2">{view.title}</h1>}
      {view.locked ? <Notice icon={Lock} text={t('widget.locked')} />
        : problem && !paused && !view.preview ? <Notice icon={isWait(problem) ? Download : TriangleAlert} alert={!isWait(problem)} text={problemText(problem)} />
        : paused && <Notice icon={Pause} text={t('widget.paused.why')} />}
      {view.preview ? <p className="m-auto max-w-52 text-center text-[13px] text-ink-2">{t('widget.preview.why')}</p> : view.locked ? <div className="flex-1" /> : open ? <Transcript lines={lines} live={!paused && !problem} /> : <div className="flex-1" />}
      <div className="relative shrink-0 border-t border-line">
        {w.error && <p role="alert" className="absolute inset-0 z-10 flex items-center justify-center bg-bg px-4 text-center text-[12px] leading-tight text-rec">{w.error}</p>}
        <div role="toolbar" aria-label={t('widget.controls')} className="flex h-11 items-center gap-0.5 pr-2 pl-3">
          <span className="flex flex-1 items-center gap-1.5">{saved ? <span role="status" className="text-[12px] text-ink-2">{t('widget.noted')}</span> : <Time view={view} levels={w.levels} />}</span>
          <Controls w={w} view={view} />
          <IconButton icon={Pin} label={t('widget.keep')} active={pinned} onClick={w.run(() => widget.panel({ to: pinned ? 'peek' : 'pinned' }))} />
          <IconButton icon={Minus} label={t('widget.hide')} onClick={w.run(widget.dismiss)} />
        </div>
        {writing && <QuickNote w={w} />}
      </div>
    </section>
  )
}
