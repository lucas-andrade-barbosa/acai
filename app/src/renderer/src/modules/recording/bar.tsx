import { useEffect, useState } from 'react'
import { Circle, Download, Pause, Play, RotateCcw, Square, TriangleAlert, X } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import { recordingContract } from '@shared/contracts/recording'
import { clock } from '@shared/transcript'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { NoticePosts, untold, useNoticePosts } from '../automations/notice'
import { useNotice } from '../privacy/notice'
import { markTold, useTold } from '../privacy/told'
import { SlowModel } from '../transcribe/settings'
import { StopLinkButton, StopLinkDeaf, useCopyNotice } from '../stoplink/bar'
import { go, useRouter } from '../../core/router'
import { Button, cx, IconButton, Spinner, toastError } from '../../ui'
import { copyText, isWait, order, problemText, recording, settingsFor, startRecording, useRecording } from './live'

/** Beside a problem that the person puts right in the settings of the system. */
function OpenSettings({ code }: { code: string }) {
  const { t } = useT()
  const open = settingsFor(code)
  return open && <Button size="sm" className="shrink-0" onClick={open}>{t('audio.mac.open')}</Button>
}

/** Two small columns of bars: the person's voice and the computer's sound. */
export function Meter() {
  const { t } = useT()
  const { mic, system } = useRecording((s) => s.levels)
  return (
    <span role="img" aria-label={t('rec.levels')} className="flex h-4 items-center gap-1">
      {([['mic', mic], ['system', system]] as const).map(([side, level]) => (
        <span key={side} data-side={side} data-level={level.toFixed(2)} className="flex h-full items-center gap-px">
          {[0.55, 1, 0.7].map((share, i) => <span key={i} style={{ height: `${Math.max(16, level * share * 100)}%` }} className={cx('w-[3px] rounded-full transition-[height] duration-100', side === 'mic' ? 'bg-accent' : 'bg-ink-2')} />)}
        </span>
      ))}
    </span>
  )
}
export const RecDot = ({ live }: { live: boolean }) => <span aria-hidden className={cx('size-2 shrink-0 rounded-full', live ? 'animate-pulse bg-rec' : 'bg-ink-3')} />

/** The bar under a note: starts, pauses and stops, and shows that both sides are being heard. */
export function RecordingBar({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const s = useRecording()
  const { text: notice, added } = useNotice({ sound: !!s.keeping })
  const told = useTold(note)
  const copyNotice = useCopyNotice(note.id, notice)
  const posts = useNoticePosts(note.id, s.startedAt)
  const [seen, setSeen] = useState('')
  if (note.trashedAt) return null
  const box = 'flex h-11 items-center gap-2 rounded-full border border-line bg-elevated pr-1.5 pl-4 shadow-pop max-[860px]:gap-1 max-[860px]:pl-3'
  if (s.noteId === note.id && s.state !== 'idle') {
    const busy = s.state === 'starting' || s.state === 'stopping'
    // an automation that did not post is said also to whom the reminder is turned off, until they close it
    const amiss = posts.filter((p) => untold(p, s.startedAt, !!s.keeping)).map((p) => `${p.id} ${p.at} ${p.status}`).join()
    const close = () => { setSeen(amiss); useRecording.setState({ tell: null }) }
    return (
      // seen also under a panel that covers the note
      <div data-stays className="flex flex-col items-center gap-2">
        {s.problem && <p role={isWait(s.problem.code) ? 'status' : 'alert'} className="flex max-w-md items-center gap-2 rounded-xl border border-line bg-elevated px-3 py-2 text-[12px] shadow-pop">{isWait(s.problem.code) ? <Download size={14} className="shrink-0 text-ink-2" aria-hidden /> : <TriangleAlert size={14} className="shrink-0 text-warning" aria-hidden />}{problemText(s.problem.code)}<OpenSettings code={s.problem.code} /></p>}
        {(s.tell === note.id || (amiss && amiss !== seen)) && (!s.problem || isWait(s.problem.code)) && (
          <div role="note" className="flex max-w-md flex-col gap-1 rounded-xl border border-line bg-elevated py-1.5 pr-1.5 pl-3 text-[12px] shadow-pop">
            <div className="flex items-center gap-2">
              <span className="flex-1">{t('rec.tell')}</span>
              <IconButton icon={X} size={14} label={t('common.close')} onClick={close} />
            </div>
            <NoticePosts posts={posts} since={s.startedAt} keeping={!!s.keeping} />
            {added && <p className="pr-1.5 text-ink-2">{t('privacy.consent.added', { sentence: added })}</p>}
            <div className="flex flex-wrap justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => go('/settings/privacy')}>{t('rec.tell.edit')}</Button>
              <Button size="sm" variant="ghost" onClick={() => void copyNotice()}>{t('rec.tell.copy')}</Button>
              {/* two separate things: that they were told, then that they agreed */}
              {told.ready && !told.current && <Button size="sm" onClick={() => markTold({ noteId: note.id, what: 'told' })}>{t('privacy.told.mark')}</Button>}
              {told.current && told.current.agreedAt === null && <Button size="sm" onClick={() => { markTold({ noteId: note.id, what: 'agreed', recording: told.current!.recording }); close() }}>{t('privacy.told.agreed')}</Button>}
            </div>
          </div>
        )}
        <StopLinkDeaf noteId={note.id} />
        <div role="group" aria-label={t('rec.bar')} className={box}>
          {busy ? <Spinner size={13} /> : <RecDot live={s.state === 'recording'} />}
          <span aria-live="polite" className="text-[13px] max-[860px]:sr-only">{t(`rec.${s.state}`)}</span>
          <span role="timer" className="min-w-10 text-[13px] text-ink-2 tabular-nums">{clock(s.elapsedMs)}</span>
          {s.state === 'recording' && <span className="max-[860px]:hidden"><Meter /></span>}
          {s.state === 'paused' ? <IconButton icon={Play} label={t('rec.resume')} onClick={() => order('resume')} /> : <IconButton icon={Pause} label={t('rec.pause')} disabled={busy} onClick={() => order('pause')} />}
          <StopLinkButton noteId={note.id} />
          <Button size="sm" icon={Square} disabled={busy} aria-label={t('rec.stop')} onClick={() => order('stop')}><span className="max-[860px]:hidden">{t('rec.stop')}</span></Button>
        </div>
      </div>
    )
  }
  if (s.interrupted.includes(note.id)) return (
    <div role="group" aria-label={t('rec.bar')} className={box}>
      <span className="text-[13px] max-[860px]:sr-only">{t('rec.interrupted')}</span>
      <Button size="sm" variant="ghost" onClick={() => { recording.finish({ noteId: note.id }).catch(toastError) }}>{t('rec.finish')}</Button>
      <Button size="sm" variant="primary" icon={Circle} onClick={() => void startRecording(note.id)}>{t('rec.continue')}</Button>
    </div>
  )
  const writing = s.writing.includes(note.id)
  return (
    <div className="flex flex-col items-center gap-2">
      {writing && <p role="status" className="flex max-w-md items-center gap-2 rounded-xl border border-line bg-elevated px-3 py-2 text-[12px] shadow-pop"><Spinner size={13} />{t('rec.writing')}</p>}
      {!writing && note.startedAt && note.endedAt && <Wordless note={note} />}
      {note.startedAt && <WhyEnded noteId={note.id} />}
      {note.startedAt && <SlowModel />}
      <Button className="!h-10 !px-5 shadow-pop" variant="primary" icon={Circle} onClick={() => void startRecording(note.id)}>{t(note.startedAt ? 'rec.continue' : 'rec.start')}</Button>
    </div>
  )
}
/** Why a recording has no text, so that an empty note is never left unexplained. */
function Wordless({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const [why, setWhy] = useState<Awaited<ReturnType<typeof recording.wordless>>>(null)
  const [lines, setLines] = useState(0)
  useEffect(() => {
    let here = true
    recording.wordless({ noteId: note.id }).then((w) => { if (here) setWhy(w) }, () => undefined)
    return () => { here = false }
  }, [note.id, note.status, note.endedAt, lines])
  // the sound can be read again later
  useEvent(recordingContract, 'linesRestored', (e) => { if (e.noteId === note.id) setLines((n) => n + 1) })
  if (!why) return null
  return (
    <p role="note" className="flex max-w-md items-center gap-2 rounded-xl border border-line bg-elevated py-1.5 pr-1.5 pl-3 text-[12px] shadow-pop">
      <span className="flex-1">{t(why === 'silence' ? 'rec.nothing' : why === 'lost' ? 'rec.unwritten' : 'rec.unread')}</span>
      <Button size="sm" variant="ghost" onClick={() => go(why === 'silence' ? '/settings/audio' : '/settings/speech')}>{t(why === 'silence' ? 'rec.nothing.check' : 'rec.unwritten.check')}</Button>
    </p>
  )
}
/** When and why the latest recording ended, if nobody ended it. */
function WhyEnded({ noteId }: { noteId: string }) {
  const { t, lang } = useT()
  const [end, setEnd] = useState<Awaited<ReturnType<typeof recording.ended>>>(null)
  useEffect(() => {
    let here = true
    setEnd(null)
    recording.ended({ noteId }).then((e) => { if (here) setEnd(e) }, () => undefined)
    return () => { here = false }
  }, [noteId])
  if (!end) return null
  const when = new Date(end.at).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return <p role="note" className="max-w-md rounded-xl border border-line bg-elevated px-3 py-2 text-center text-[12px] text-ink-2 shadow-pop">{t(`rec.ended.${end.why}`, { when })}</p>
}

/** The note being recorded, or cut short, when another screen is open. */
function useElsewhere() {
  const { state, noteId, elapsedMs, interrupted } = useRecording()
  const path = useRouter((r) => r.path)
  const id = state === 'idle' ? interrupted[0] : noteId
  return id && path.split('?')[0] !== `/note/${id}` ? { state, id, elapsedMs } : null
}
/** The same as in the sidebar, in the little room of the title bar while that is closed. */
export function TitleRecording() {
  const { t } = useT()
  const on = useElsewhere()
  if (!on) return null
  const said = on.state === 'idle' ? t('rec.interrupted.any') : `${t(`rec.${on.state}`)}. ${t('rec.open')}`
  return (
    <button type="button" aria-label={said} title={said} onClick={() => go(`/note/${on.id}`)} className="no-drag ml-1 flex h-7 items-center gap-1.5 rounded-lg border border-line bg-raised px-2 text-[12px] text-ink-2 hover:bg-fill">
      <RecDot live={on.state === 'recording'} />
      {on.state === 'idle' ? <RotateCcw size={13} aria-hidden /> : <span className="tabular-nums">{clock(on.elapsedMs)}</span>}
    </button>
  )
}
/** In the sidebar, so a recording is never forgotten while the person looks at something else. */
export function SidebarRecording() {
  const { t } = useT()
  const on = useElsewhere()
  if (!on) return null
  const { state, id, elapsedMs } = on
  return (
    <button type="button" onClick={() => go(`/note/${id}`)} title={t(state === 'idle' ? 'rec.interrupted.any' : 'rec.open')} className="mb-1 flex min-h-9 items-center gap-2.5 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-left text-[12px] hover:bg-fill">
      <RecDot live={state === 'recording'} />
      {state === 'idle' ? <span className="flex-1">{t('rec.interrupted.any')}</span> : <><span className="flex-1 truncate">{t(`rec.${state}`)}</span><span className="text-ink-2 tabular-nums">{clock(elapsedMs)}</span></>}
    </button>
  )
}
