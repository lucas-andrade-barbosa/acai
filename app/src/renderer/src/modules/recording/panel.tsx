import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ChevronDown, ChevronUp, Clock, Copy, Eraser, EyeOff, ListChecks, MessageSquareText, MoreHorizontal, RefreshCw, Search, Trash2, Undo2, UserRound, X } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import type { Segment } from '@shared/types'
import { clock, findAll, parseClock, readable, sameTurns, turns, whyMissing, type Turn } from '@shared/transcript'
import { isAtEnd, useAtEnd } from '../../core/at-end'
import { useT } from '../../core/i18n'
import { keyLabel, mainKey } from '../../core/platform'
import { queryOf, useRouter } from '../../core/router'
import { Button, cx, Empty, IconButton, Input, Menu, Spinner } from '../../ui'
import { openRedaction } from '../privacy/redact'
import { NameVoice } from './name-voice'
import { AgainDialog, AgainStrip, CompareDialog, forgetEarlier, undoAgain, useAgain, whereIs } from './again'
import { Player, usePlayer } from './player'
import { copyLines, removeAll, removeLines, removeSound, showHidden, useRecording, useTranscript } from './live'
import { useSpeechComing } from './coming'

function Marked({ text, query, current }: { text: string; query: string; current: number }) {
  const found = findAll(text, query)
  if (!found.length) return <>{text}</>
  const out: React.ReactNode[] = []
  let at = 0
  for (const [i, [start, end]] of found.entries()) {
    out.push(text.slice(at, start), <mark key={i} data-current={i === current || undefined} className={cx('rounded-[3px] text-inherit', i === current ? 'bg-accent text-ink-inv' : 'bg-accent-soft')}>{text.slice(start, end)}</mark>)
    at = end
  }
  return <>{out}{text.slice(at)}</>
}

interface LineProps { line: Segment; last: boolean; query: string; current: number; target: boolean; heard: boolean; picking: boolean; picked: boolean; onPick(id: string): void; onName(id: string): void }
function Line({ line, last, query, current, target, heard, picking, picked, onPick, onName }: LineProps) {
  const { t } = useT()
  // the buttons exist only for the line the person is at: a long meeting has thousands of lines
  const [over, setOver] = useState(false)
  const [focused, setFocused] = useState(false)
  const text = <span className={cx('selectable', !line.final && 'text-ink-2')}><Marked text={line.text} query={query} current={current} /></span>
  return (
    <div id={`line-${line.id}`} data-line data-target={target || undefined} data-heard={heard || undefined} tabIndex={picking ? undefined : last || focused ? 0 : -1}
      onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)} onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false) }}
      className={cx('relative rounded-md px-1 text-[13px]/5 transition-colors', (target || heard) && 'bg-accent-soft', picked && 'bg-accent-soft')}>
      {picking ? <label className="flex items-start gap-2"><input type="checkbox" checked={picked} onChange={() => onPick(line.id)} aria-label={t('transcript.pick', { text: line.text })} className="mt-1 accent-[var(--accent)]" />{text}</label> : text}
      {!picking && line.hidden && <button type="button" onClick={() => showHidden(line.noteId, [line.id])} className="ml-1.5 inline-flex items-center gap-1 align-baseline text-[12px] text-accent hover:underline"><Undo2 size={12} aria-hidden />{t('transcript.hidden.back')}</button>}
      {!picking && !line.hidden && line.final && (over || focused) && (
        <span className="absolute -top-2 right-0 flex rounded-lg border border-line bg-elevated shadow-pop">
          <IconButton size={13} className="!size-6" icon={Copy} label={t('transcript.copyLine')} onClick={() => void copyLines([line])} />
          <IconButton size={13} className="!size-6" icon={UserRound} label={t('transcript.who')} onClick={() => onName(line.id)} />
          <IconButton size={13} className="!size-6" icon={Trash2} label={t('transcript.deleteLine')} onClick={() => void removeLines(line.noteId, [line.id])} />
        </span>
      )}
    </div>
  )
}

interface TurnProps { turn: Turn; name: string; last: boolean; query: string; now: { id: string; i: number } | undefined; target: string | null; heard: string | null; picked: Set<string> | null; onPick(id: string): void; onTime(id: string): void; onListen: ((id: string) => void) | null; onName(id: string): void }
/** Drawn again only when something in this turn changed. */
const TurnView = memo(function TurnView({ turn, name, last, query, now, target, heard, picked, onPick, onTime, onListen, onName }: TurnProps) {
  const { t } = useT()
  return (
    <article aria-label={`${name}, ${clock(turn.startMs)}`} className={cx('mb-3 flex flex-col', turn.hidden && 'opacity-70', '[contain-intrinsic-size:auto_64px] [content-visibility:auto]', turn.side === 'me' ? 'items-end' : 'items-start')}>
      <div className="mb-0.5 flex items-baseline gap-1.5 px-2 text-[11px] text-ink-3"><button type="button" tabIndex={-1} title={t('transcript.who')} onClick={() => onName(turn.lines[0]!.id)} className="font-medium text-ink-2 hover:text-ink hover:underline">{name}</button><button type="button" tabIndex={-1} title={onListen ? t('sound.from') : undefined} onClick={() => (onListen ?? onTime)(turn.lines[0]!.id)} className="tabular-nums hover:text-ink hover:underline">{clock(turn.startMs)}</button>{turn.hidden && <span>{t('transcript.hidden.mark')}</span>}</div>
      <div className={cx('max-w-[88%] rounded-2xl px-2 py-1.5', turn.side === 'me' ? 'rounded-tr-md bg-tint' : 'rounded-tl-md bg-fill')}>
        {turn.lines.map((l, i) => <Line key={l.id} line={l} last={last && i === turn.lines.length - 1} query={query} current={now?.id === l.id ? now.i : -1} target={target === l.id} heard={heard === l.id} picking={!!picked} picked={!!picked?.has(l.id)} onPick={onPick} onName={onName} />)}
      </div>
    </article>
  )
}, (a, b) => a.turn === b.turn && a.name === b.name && a.last === b.last && a.onListen === b.onListen && a.query === b.query && !a.picked === !b.picked && a.turn.lines.every((l) => (
  (a.now?.id === l.id ? a.now.i : -1) === (b.now?.id === l.id ? b.now.i : -1) && (a.target === l.id) === (b.target === l.id) && (a.heard === l.id) === (b.heard === l.id) && !!a.picked?.has(l.id) === !!b.picked?.has(l.id))))

/** Opened from a link such as `?panel=transcript&line=<id>` or `&t=<ms>`, it goes straight to that moment. */
export function TranscriptPanel({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const { lines: all, loading } = useTranscript(note.id)
  const [unhide, setUnhide] = useState(false)
  const repeated = useMemo(() => all.reduce((n, l) => n + (l.hidden && !l.redacted ? 1 : 0), 0), [all])
  const lines = useMemo(() => readable(all, unhide), [all, unhide])
  const live = useRecording((s) => s.noteId === note.id && s.state === 'recording')
  const recorded = useRecording((s) => s.noteId === note.id)
  const keeping = useRecording((s) => s.noteId === note.id && !!s.keeping)
  /** something was recorded, and its words are still to be written */
  const coming = useSpeechComing() && (recorded || !!note.startedAt)
  const path = useRouter((s) => s.path)
  const drawn = useRef<Turn[]>([])
  const grouped = useMemo(() => (drawn.current = sameTurns(drawn.current, turns(lines))), [lines])
  const ordered = useMemo(() => grouped.flatMap((g) => g.lines), [grouped])

  const list = useRef<HTMLDivElement>(null)
  // a conversation in progress is followed; a finished one is read from its start
  const [atEnd, setAtEnd] = useState(live)
  useEffect(() => { if (live) setAtEnd(true) }, [live])
  const [target, setTarget] = useState<string | null>(null)
  /** why the line of the link that was opened is not here */
  const [missing, setMissing] = useState<'hidden' | 'gone' | null>(null)
  const [bar, setBar] = useState<'find' | 'goto' | null>(null)
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const [time, setTime] = useState('')
  const [badTime, setBadTime] = useState(false)
  const [naming, setNaming] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string> | null>(null)

  const hits = useMemo(() => (bar === 'find' ? ordered.flatMap((l) => findAll(l.text, query).map((_, i) => ({ id: l.id, i }))) : []), [bar, ordered, query])
  const now = hits.length ? hits[Math.min(hit, hits.length - 1)] : undefined
  const show = (id: string) => {
    setAtEnd(false)
    const line = document.getElementById(`line-${id}`), turn = line?.closest('article')
    // A turn not drawn yet has a guessed height. One in view that grew after the scroll would push the line out,
    // so what will be in view around the line is drawn first.
    if (turn) turn.style.contentVisibility = 'visible'
    for (const side of ['previousElementSibling', 'nextElementSibling'] as const) {
      let room = list.current?.clientHeight ?? 0
      for (let el = turn?.[side]; el instanceof HTMLElement && room > 0; el = el[side]) { el.style.contentVisibility = 'visible'; room -= el.offsetHeight }
    }
    line?.scrollIntoView({ block: 'center' })
  }
  const jump = useCallback((id: string) => { setMissing(null); setTarget(id); show(id) }, [])
  /** the line being said at a moment, or the next one */
  const lineAt = (ms: number) => ordered.find((l) => l.endMs > ms) ?? ordered.at(-1)

  const player = usePlayer(note.id)
  const again = useAgain(note.id)
  const [asking, setAsking] = useState<'choose' | 'compare' | null>(null)
  const starts = useRef<Segment[]>([])
  starts.current = ordered
  const listen = useCallback((id: string) => { const line = starts.current.find((l) => l.id === id); if (line) player.play(line.startMs) }, [player.play])
  // of people who speak at the same time, the one who began last
  const heard = player.on ? ordered.findLast((l) => l.startMs <= player.at + 50 && l.endMs > player.at)?.id ?? null : null
  useEffect(() => { if (heard && player.playing) document.getElementById(`line-${heard}`)?.scrollIntoView({ block: 'nearest' }) }, [heard, player.playing])

  useAtEnd(list, atEnd, lines)
  useEffect(() => { if (now) show(now.id) }, [now?.id, now?.i])
  const ready = !loading && ordered.length > 0
  useEffect(() => {
    if (!ready) return
    const q = queryOf(path), ms = Number(q.get('t'))
    const line = q.get('line') ? ordered.find((l) => l.id === q.get('line')) : q.has('t') && Number.isFinite(ms) ? lineAt(ms) : undefined
    if (line) return jump(line.id)
    // a link made before the note was transcribed again
    const lineId = q.get('line')
    if (!lineId) return
    let off = false
    whereIs(note.id, lineId).then((id) => { if (id && !off) jump(id) }, () => undefined)
    return () => { off = true }
    // only when the link changes, not with every new line
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, path])
  useEffect(() => {
    const id = loading ? null : queryOf(path).get('line')
    setMissing(id ? whyMissing(id, ordered, all) : null)
    // said when a link is opened, not when a line goes away later
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, path])
  useEffect(() => { if (!target) return; const id = setTimeout(() => setTarget(null), 2500); return () => clearTimeout(id) }, [target])

  const open = (which: 'find' | 'goto' | null) => { setBar(which); setQuery(''); setHit(0); setTime(''); setBadTime(false) }
  const step = (by: number) => { if (hits.length) setHit((h) => (Math.min(h, hits.length - 1) + by + hits.length) % hits.length) }
  const goto = () => {
    const ms = parseClock(time), line = ms === null ? undefined : lineAt(ms)
    setBadTime(!line)
    if (line) jump(line.id)
  }
  const name = (turn: Turn) => turn.speaker ?? t(turn.side === 'me' ? 'common.me' : 'transcript.them')
  const pick = useCallback((id: string) => setPicked((p) => { const next = new Set(p); if (!next.delete(id)) next.add(id); return next }), [])
  /** up and down go from line to line once one of them has the focus */
  const walk = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !(e.target as HTMLElement).matches('[data-line]')) return
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-line]')]
    all[all.indexOf(e.target as HTMLElement) + (e.key === 'ArrowUp' ? -1 : 1)]?.focus()
    e.preventDefault()
  }

  return (
    <div className="flex h-full flex-col" onKeyDown={(e) => {
      if (mainKey(e) && e.key === 'f') { e.preventDefault(); open('find') }
      if (e.key === 'Escape' && (bar || picked)) { e.stopPropagation(); open(null); setPicked(null) }
    }}>
      <header className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line pr-2 pl-4">
        <h2 className="flex-1 text-[13px] font-semibold">{t('transcript.title')}</h2>
        <IconButton icon={Search} label={`${t('transcript.find')} (${keyLabel('Ctrl+F')})`} active={bar === 'find'} disabled={!ordered.length} onClick={() => open(bar === 'find' ? null : 'find')} />
        <IconButton icon={Copy} label={t('transcript.copyAll')} disabled={!ordered.length} onClick={() => void copyLines(ordered)} />
        <Menu align="end" trigger={<button type="button" aria-label={t('common.more')} disabled={!ordered.length && !player.length && !keeping && !again.previous} className="inline-flex size-7 items-center justify-center rounded-lg text-ink-2 hover:bg-fill disabled:opacity-40"><MoreHorizontal size={16} aria-hidden /></button>} items={[
          { label: t('transcript.goto'), icon: Clock, run: () => open('goto') },
          { label: t('transcript.select'), icon: ListChecks, run: () => setPicked(new Set()) },
          ...(player.length && !recorded ? [{ label: t('again.open'), icon: RefreshCw, disabled: !!again.job, run: () => setAsking('choose') }] : []),
          ...(again.previous && !recorded ? [{ label: t('again.undo'), icon: Undo2, run: () => undoAgain(note.id) }, { label: t('again.forget'), icon: Eraser, run: () => void forgetEarlier(note.id) }] : []),
          '-',
          { label: t('privacy.redact.menu'), icon: EyeOff, run: () => openRedaction(note.id) },
          { label: t('transcript.deleteAll'), icon: Trash2, danger: true, run: () => void removeAll(note.id) },
          ...(player.length || keeping ? [{ label: t('sound.delete'), icon: Trash2, danger: true, run: () => void removeSound(note.id) }] : []),
        ]} />
      </header>
      {bar === 'find' && (
        <div role="search" className="flex items-center gap-1 border-b border-line px-3 py-2">
          <Input autoFocus aria-label={t('transcript.find')} placeholder={t('transcript.find')} value={query} onChange={(e) => { setQuery(e.target.value); setHit(0) }} onKeyDown={(e) => { if (e.key === 'Enter') step(e.shiftKey ? -1 : 1) }} />
          <span role="status" className="shrink-0 px-1 text-[12px] text-ink-2 tabular-nums">{query && (hits.length ? t('transcript.found', { at: Math.min(hit, hits.length - 1) + 1, n: hits.length }) : t('transcript.none'))}</span>
          <IconButton icon={ChevronUp} label={t('transcript.previous')} disabled={!hits.length} onClick={() => step(-1)} />
          <IconButton icon={ChevronDown} label={t('transcript.next')} disabled={!hits.length} onClick={() => step(1)} />
          <IconButton icon={X} label={t('common.close')} onClick={() => open(null)} />
        </div>
      )}
      {bar === 'goto' && (
        <form className="border-b border-line px-3 py-2" onSubmit={(e) => { e.preventDefault(); goto() }}>
          <div className="flex items-center gap-1"><Input autoFocus aria-label={t('transcript.goto')} aria-invalid={badTime} placeholder="12:30" value={time} onChange={(e) => { setTime(e.target.value); setBadTime(false) }} /><Button type="submit">{t('transcript.goto.go')}</Button><IconButton icon={X} label={t('common.close')} onClick={() => open(null)} /></div>
          <p role={badTime ? 'alert' : undefined} className={cx('mt-1 text-[12px]', badTime ? 'text-danger' : 'text-ink-3')}>{t(badTime ? 'transcript.goto.bad' : 'transcript.goto.hint')}</p>
        </form>
      )}
      <AgainStrip noteId={note.id} state={again} onCompare={() => setAsking('compare')} />
      {repeated > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line py-1 pr-2 pl-4 text-[12px] text-ink-2">
          <span className="flex-1" title={t('transcript.hidden.why')}>{t('transcript.hidden', { n: repeated })}</span>
          {unhide && <Button size="sm" onClick={() => showHidden(note.id)}>{t('transcript.hidden.all')}</Button>}
          <Button size="sm" aria-expanded={unhide} onClick={() => { setMissing(null); setUnhide(!unhide) }}>{t(unhide ? 'transcript.hidden.close' : 'transcript.hidden.show')}</Button>
        </div>
      )}
      <div role="status">{missing && <p className="border-b border-line px-4 py-2 text-[12px] text-ink-2">{t(`transcript.missing.${missing}`)}</p>}</div>
      <div className="relative min-h-0 flex-1">
        <div ref={list} tabIndex={0} role="log" aria-label={t('transcript.title')} aria-live="off" onKeyDown={walk} onScroll={(e) => setAtEnd(isAtEnd(e.currentTarget, 40))} className="h-full overflow-y-auto px-3 pt-4 pb-10">
          {loading ? <Spinner /> : !ordered.length ? <Empty icon={MessageSquareText} title={t(coming ? 'transcript.coming' : live ? 'transcript.listening' : 'transcript.empty')} body={t(coming ? 'transcript.coming.body' : 'transcript.empty.body')} /> : grouped.map((turn, i) => <TurnView key={turn.key} turn={turn} name={name(turn)} last={i === grouped.length - 1} query={bar === 'find' ? query : ''} now={now} target={target} heard={heard} picked={picked} onPick={pick} onTime={jump} onListen={player.length ? listen : null} onName={setNaming} />)}
        </div>
        {!atEnd && live && !picked && <Button size="sm" variant="primary" icon={ArrowDown} className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-pop" onClick={() => setAtEnd(true)}>{t('transcript.live')}</Button>}
      </div>
      {player.length > 0 && !live && <Player player={player} />}
      {asking === 'choose' && <AgainDialog noteId={note.id} onClose={() => setAsking(null)} />}
      {asking === 'compare' && again.ready && <CompareDialog noteId={note.id} ready={again.ready} earlier={!!again.previous} onClose={() => setAsking(null)} />}
      <NameVoice note={note} turn={(naming && grouped.find((g) => g.lines.some((l) => l.id === naming))) || null} lines={ordered} onClose={() => setNaming(null)} />
      {picked && (
        <footer className="flex shrink-0 items-center gap-1 border-t border-line px-3 py-2">
          <span role="status" className="flex-1 text-[12px] text-ink-2">{t('transcript.selected', { n: picked.size })}</span>
          <IconButton icon={Copy} label={t('common.copy')} disabled={!picked.size} onClick={() => void copyLines(ordered.filter((l) => picked.has(l.id)))} />
          <IconButton icon={Trash2} label={t('common.delete')} disabled={!picked.size} onClick={() => { void removeLines(note.id, [...picked]).then((done) => { if (done) setPicked(null) }) }} />
          <Button size="sm" onClick={() => setPicked(null)}>{t('common.done')}</Button>
        </footer>
      )}
    </div>
  )
}
