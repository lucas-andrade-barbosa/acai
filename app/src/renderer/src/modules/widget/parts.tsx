import { useEffect, useRef } from 'react'
import { ExternalLink, Pause, Play, Square, StickyNote } from 'lucide-react'
import type { WidgetView } from '@shared/contracts/widget'
import { useT } from '../../core/i18n'
import { Button, cx, IconButton } from '../../ui'
import { widget, type Levels, type Widget } from './use-widget'

const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

export function Meter({ levels, label }: { levels: Levels; label: string }) {
  const level = Math.max(levels.mic, levels.system)
  return (
    <span role="img" aria-label={label} data-level={level.toFixed(2)} className="flex h-4 w-5 items-center justify-center gap-0.5">
      {[0.55, 1, 0.7].map((share, i) => <span key={i} style={{ height: `${Math.max(18, Math.min(1, level * share) * 100)}%` }} className="w-[3px] rounded-full bg-accent transition-[height] duration-100" />)}
    </span>
  )
}

export function Time({ view, levels }: { view: WidgetView; levels: Levels }) {
  return (
    <>
      <span aria-hidden className={cx('size-2 shrink-0 rounded-full', view.state === 'paused' || view.preview ? 'bg-ink-3' : 'animate-pulse bg-rec')} />
      <span role="timer" className="w-12 shrink-0 text-[13px] font-medium tabular-nums">{clock(levels.elapsedMs)}</span>
    </>
  )
}

/** Pause, stop, quick note and the note itself. */
export function Controls({ w, view }: { w: Widget; view: WidgetView }) {
  const { t } = useT()
  const paused = view.state === 'paused', idle = view.preview
  return (
    <>
      <IconButton icon={paused ? Play : Pause} label={t(paused ? 'widget.resume' : 'widget.pause')} disabled={idle} onClick={w.run(paused ? widget.resume : widget.pause)} />
      <IconButton icon={Square} size={13} label={t('widget.stop')} disabled={idle} onClick={w.run(widget.stop)} />
      <IconButton icon={StickyNote} label={t('widget.note')} active={w.writing} disabled={idle || w.locked} onClick={() => w.write(!w.writing)} />
      <IconButton icon={ExternalLink} label={t('widget.open')} disabled={idle} onClick={w.run(widget.openNote)} />
    </>
  )
}

export function QuickNote({ w }: { w: Widget }) {
  const { t } = useT()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!w.locked) input.current?.focus() }, [w.locked])
  return (
    <form className="flex shrink-0 gap-1.5 px-2 pb-2" onSubmit={(e) => { e.preventDefault(); w.keep() }}>
      <input ref={input} aria-label={t('widget.note')} placeholder={t('widget.note.placeholder')} value={w.text} disabled={w.locked} maxLength={2000} onChange={(e) => w.type(e.target.value)}
        className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-fill px-2.5 text-[13px] outline-none focus:border-line-strong disabled:opacity-50" />
      <Button size="sm" variant="primary" type="submit" disabled={w.locked}>{t('common.save')}</Button>
    </form>
  )
}
