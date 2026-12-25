import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, PencilLine, Undo2, X } from 'lucide-react'
import { chatContract, type NoteChange } from '@shared/contracts/chat'
import { notesContract } from '@shared/contracts/notes'
import type { Id } from '@shared/types'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { mainKey } from '../../core/platform'
import { useQuery } from '../../core/query'
import { go, useRouter } from '../../core/router'
import { Button, cx, Textarea, toastError } from '../../ui'
import { Card, CARD_TEXT } from './card'
import { compare, shorten, type Line, type Part } from './compare'
import { chat, saveEditors } from './live'
import { kindOf } from './rows'

/** The changes an answer proposes, each with the old and the new text. */
export function Changes({ messageId }: { messageId: Id }) {
  const q = useQuery(`changes:${messageId}`, () => chat.changes({ messageId }))
  const about = (ids: Id[]) => { if (q.data?.some((c) => ids.includes(c.noteId))) q.reload() }
  useEvent(chatContract, 'changeAnswered', ({ id }) => { if (q.data?.some((c) => c.id === id)) q.reload() })
  useEvent(chatContract, 'threadsChanged', q.reload)
  useEvent(notesContract, 'changed', ({ ids }) => about(ids))
  return <>{q.data?.map((c) => <Change key={c.id} c={c} />)}</>
}

function Change({ c }: { c: NoteChange }) {
  const { t } = useT()
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const first = useRef<HTMLButtonElement>(null), answered = useRef<NoteChange['state'] | null>(null), left = useRef(false)
  const lines = useMemo(() => compare(c.old, c.new), [c.old, c.new])
  // the button that was used is gone, so the keyboard goes on from the one in its place
  useEffect(() => { if (!busy && answered.current && answered.current !== c.state) { answered.current = null; first.current?.focus() } }, [c.state, busy])
  useEffect(() => { if (text === null && left.current) { left.current = false; first.current?.focus() } }, [text])
  const leave = () => { left.current = true; setText(null) }
  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    answered.current = c.state
    try { await work(); setText(null) } catch (e) { answered.current = null; toastError(e) } finally { setBusy(false) }
  }
  const accept = () => run(async () => {
    // words still being typed are stored first: then the note is no longer the one this was made from, and the change is refused
    await saveEditors()
    await chat.acceptChange({ id: c.id, ...(text === null ? {} : { text }) })
    if (useRouter.getState().path.startsWith(`/note/${c.noteId}`)) go(`/note/${c.noteId}?panel=chat${c.field === 'userDoc' ? '&view=mine' : ''}`, { replace: true })
  })
  const reopen = () => run(async () => { await saveEditors(); await chat.reopenChange({ id: c.id }) })
  const title = c.title || t('common.untitled')
  const added = lines.filter((l) => l.kind === 'new').length, removed = lines.filter((l) => l.kind === 'old').length, changed = lines.filter((l) => l.kind === 'mixed').length
  const open = c.state === 'open' && !c.late
  const compared = <div role="group" tabIndex={0} aria-label={t('chat.change.compare')} className={CARD_TEXT}>{shorten(lines).map((l, i) => (l.kind === 'skipped' ? <p key={i} className="px-3 py-1 text-[12px] text-ink-3">{t('chat.change.skipped', { n: l.n })}</p> : <Row key={i} l={l} />))}</div>
  const counts = [changed && t('chat.change.changed', { n: changed }), removed && t('chat.change.removed', { n: removed }), added && t('chat.change.added', { n: added })].filter(Boolean).join(', ') || t('chat.change.form')
  return (
    <Card label={t('chat.change', { title })} icon={PencilLine} title={t(`chat.change.${c.field}`)}
      about={<><button type="button" onClick={() => go(`/note/${c.noteId}${c.field === 'userDoc' ? '?view=mine' : ''}`)} className="max-w-full truncate align-bottom underline underline-offset-2 hover:text-ink">{title}</button> · {counts}</>}
      status={`${c.state === 'open' ? (c.late ? t('chat.change.late') : '') : t(`chat.change.${c.state}`)}${c.state === 'accepted' ? ` ${t('chat.change.kept')}` : ''}`}
      buttons={<>
        {open && text === null && <><Button ref={first} size="sm" variant="primary" icon={Check} disabled={busy} onClick={() => void accept()}>{t('chat.change.accept')}</Button><Button size="sm" icon={PencilLine} disabled={busy} onClick={() => setText(c.after)}>{t('chat.change.edit')}</Button><Button size="sm" variant="ghost" icon={X} disabled={busy} onClick={() => void run(() => chat.refuseChange({ id: c.id }))}>{t('chat.change.refuse')}</Button></>}
        {open && text !== null && <Button size="sm" variant="primary" icon={Check} disabled={busy || !text.trim()} onClick={() => void accept()}>{t('chat.change.acceptMine')}</Button>}
        {text !== null && <Button size="sm" variant="ghost" disabled={busy} onClick={leave}>{t('common.cancel')}</Button>}
      </>}
      after={c.state !== 'open' && !c.late && <Button ref={first} size="sm" variant="ghost" icon={Undo2} disabled={busy} onClick={() => void reopen()}>{t('chat.undo')}</Button>}>
      {text === null ? compared : <div className="border-y border-line p-2"><Textarea autoFocus aria-label={t('chat.change.text')} value={text} onChange={(e) => setText(e.target.value)} className="min-h-48 text-[13px]/5" onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); leave() }
        if (e.key === 'Enter' && mainKey(e) && text.trim()) { e.preventDefault(); void accept() }
      }} /></div>}
    </Card>
  )
}

const LOOK = { same: '', old: 'bg-danger-soft', new: 'bg-[color-mix(in_srgb,var(--success)_14%,transparent)]', mixed: 'bg-fill' }
const SIGN = { same: '', old: '−', new: '+', mixed: '±' }
function Row({ l }: { l: Line }) {
  const { t } = useT()
  const names = (forms: string[]) => forms.map((f) => t(`chat.form.${known(f)}`)).join(', ')
  const own = (['apart', 'joined', 'other'] as const).filter((f) => l.gains.includes(f)), gains = l.gains.filter((f) => !own.some((o) => o === f))
  return (
    <p className={cx('flex gap-2 px-3 py-0.5 break-words whitespace-pre-wrap', LOOK[l.kind])}>
      <span aria-hidden className="w-2 shrink-0 text-ink-2">{SIGN[l.kind]}</span>
      <span className="min-w-0 flex-1">
        {l.kind !== 'same' && <Aloud>{`${t(`chat.line.${l.kind}`)} `}</Aloud>}
        {l.parts.some((p) => p.text.trim()) ? l.parts.map((p, i) => <Said key={i} p={p} whole={l.kind !== 'mixed'} />) : <Said p={{ kind: l.kind === 'mixed' ? 'same' : l.kind, text: t('chat.line.empty'), marks: [] }} whole />}
        {(l.loses.length > 0 || l.gains.length > 0) && <span className="block text-[12px] text-ink-2">{[l.loses.length ? t('chat.form.loses', { list: names(l.loses) }) : '', gains.length ? t('chat.form.gains', { list: names(gains) }) : '', ...own.map((f) => t(`chat.form.${f}`))].filter(Boolean).join(' ')}</span>}
      </span>
    </p>
  )
}
/** For a screen reader, which seldom says that text is struck or underlined; it is not copied with the text. */
const Aloud = ({ children }: { children: string }) => <span className="sr-only select-none">{children}</span>
const MARKS: Record<string, string> = { bold: 'font-semibold', italic: 'italic', underline: 'underline', strike: 'line-through', code: 'font-mono text-[12px]', source: 'text-ink-2' }
const NAMED = new Set(['text', 'heading1', 'heading2', 'heading3', 'bullets', 'numbers', 'tasks', 'quote', 'table', 'codeBlock', 'image', 'rule', 'bold', 'italic', 'underline', 'strike', 'code', 'link', 'noteLink', 'mention', 'source'])
const known = (form: string): string => (NAMED.has(form) ? form : 'unknown')

/** Struck and underlined besides the colour, which not everyone sees, and said in words. */
function Said({ p, whole }: { p: Part; whole: boolean }) {
  const { t } = useT()
  // pictures often have the same name, so each is seen as well
  const picture = p.marks.find((m) => m.startsWith('image acai-file:'))?.slice(6)
  const text = picture ? <><img alt="" src={picture} className="mr-1.5 inline-block h-10 max-w-24 rounded object-contain align-middle" />{p.text}</> : p.marks.reduce<ReactNode>((inner, m) => (MARKS[kindOf(m)] ? <span className={MARKS[kindOf(m)]}>{inner}</span> : inner), p.text)
  if (p.kind === 'same') return text
  const aloud = whole ? '' : `${t(`chat.word.${p.kind}`)} `, form = p.marks.length ? ` (${p.marks.map((m) => t(`chat.form.${known(kindOf(m))}`)).join(', ')})` : ''
  const said = <>{aloud && <Aloud>{aloud}</Aloud>}{text}{(aloud || form) && <Aloud>{`${form}${whole ? '' : '; '}`}</Aloud>}</>
  return p.kind === 'old' ? <del className="text-danger">{said}</del> : <ins className="underline decoration-success underline-offset-2">{said}</ins>
}
