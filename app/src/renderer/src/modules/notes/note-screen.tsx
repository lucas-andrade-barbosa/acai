import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { ArrowLeft, FileText, MoreHorizontal, RotateCcw } from 'lucide-react'
import { notesContract, type NoteDetail } from '@shared/contracts/notes'
import { client, useEvent } from '../../core/api'
import { t as translate, useT } from '../../core/i18n'
import { replaceKeys } from '../../core/platform'
import { noteActions, notePanels, slots } from '../../core/registry'
import { useQuery } from '../../core/query'
import { go, queryOf, useRouter } from '../../core/router'
import { Boundary, Button, cx, Empty, IconButton, Menu, Page, Spinner, toast, toastError } from '../../ui'
import { Tabs } from '../../ui/tabs'
import { autosaveFor, flushAll } from './autosave'
import { pressed } from '../library/shortcuts'
import { knowTitle, recovery, saveTitle } from './recovery'
import { focusText } from './editor/focus'
import { goWith } from './go-with'
import { FindBar, type FindAsk } from './editor/find-bar'
import { NoteEditor } from './editor/note-editor'
import { OwnVersions } from './own-versions'

const notes = client(notesContract)
type View = 'ai' | 'mine'

// said in the person's language, whichever screen is open when it happens
recovery.name = (title) => translate('notes.recovered.title', { title: (title || translate('common.untitled')).slice(0, 470) })
const opens = (id: string) => ({ label: translate('notes.recovered.open'), run: () => go(`/note/${id}`) })
recovery.told = (title, id) => toast(translate('notes.recovered', { title }), { stays: true, action: opens(id) })
recovery.toldTitle = (title, id) => toast(translate('notes.recovered.onlyTitle', { title }), { stays: true, ...(id ? { action: opens(id) } : {}) })

/** The note page's frame. The transcript, chat and recording bar are filled in by their own modules. */
export function NoteScreen({ params }: { params: Record<string, string> }) {
  const { t } = useT()
  const id = params.id!
  // text still on its way to the database must arrive before the note is read again
  const q = useQuery(`note:${id}`, async () => { await flushAll(); return notes.get({ id }) })
  useEvent(notesContract, 'changed', ({ ids }) => { if (ids.includes(id)) q.reload() })
  if (q.error) return <Empty icon={FileText} title={t('error.note_not_found')} />
  if (!q.data) return <div className="p-8"><Spinner /></div>
  return <NoteView key={id} note={q.data} />
}

function NoteView({ note }: { note: NoteDetail }) {
  const { t, lang } = useT()
  const id = note.id
  const query = queryOf(useRouter((s) => s.path))
  const panel = notePanels.find((p) => p.id === query.get('panel'))
  const writing = note.status === 'processing'
  const hasAi = !!note.aiDoc || writing
  // AI notes that arrive while the person writes wait in their tab instead of taking the place of the text
  const [typing, setTyping] = useState(false)
  const [had, setHad] = useState(hasAi)
  const [stay, setStay] = useState(false)
  if (had !== hasAi) { setHad(hasAi); setStay(hasAi && typing) }
  const view: View = hasAi && !stay && query.get('view') !== 'mine' ? 'ai' : 'mine'
  const [editor, setEditor] = useState<Editor | null>(null)
  const live = useRef<Editor | null>(null)
  const onEditor = useCallback((e: Editor | null) => { live.current = e; setEditor(e) }, [])
  const closePanel = () => goWith(id, { panel: null, line: null, t: null })
  const [failed, setFailed] = useState(false)
  const [finding, setFinding] = useState<FindAsk | null>(null)
  const onSaveState = useCallback((s: 'saved' | 'failed') => setFailed(s === 'failed'), [])
  const trashed = note.trashedAt !== null

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const replace = pressed(replaceKeys(), e)
      if (!e.defaultPrevented && (replace || pressed('Ctrl+F', e))) { e.preventDefault(); setFinding((f) => ({ n: (f?.n ?? 0) + 1, replace })) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const actions = noteActions.filter((a) => a.when?.(note) ?? true)
  const start = new Date(note.startedAt ?? note.createdAt)
  return (
    // in a narrow window a panel takes the place of the note, over it
    <div className={cx('relative flex h-full', panel && 'max-[860px]:flex-col')}>
      <div className={cx('relative min-w-0 flex-1', panel && 'max-[860px]:absolute max-[860px]:inset-0')}>
        {finding && editor && <FindBar key={view} editor={editor} asked={finding} onClose={() => { setFinding(null); focusText(editor) }} />}
        <Page>
          {trashed && <div role="status" className="mb-4 flex items-center justify-between gap-3 rounded-xl bg-fill px-4 py-2 text-[13px]"><span>{t('notes.inTrash')}</span><Button size="sm" icon={RotateCcw} onClick={() => notes.restore({ ids: [id] }).catch(toastError)}>{t('notes.restore')}</Button></div>}
          <div className="flex items-start gap-1">
            <Title note={note} readOnly={trashed} onSaveState={onSaveState} onLeave={() => focusText(live.current, 'start')} />
            {notePanels.map((p) => <IconButton key={p.id} icon={p.icon} label={t(p.label)} active={panel === p} onClick={() => { if (panel === p) closePanel(); else goWith(id, { panel: p.id, line: null, t: null }) }} />)}
            {actions.length > 0 && <Menu align="end" trigger={<button type="button" aria-label={t('common.more')} className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-2 hover:bg-fill"><MoreHorizontal size={16} aria-hidden /></button>} items={actions.map((a) => ({ label: t(a.label), icon: a.icon, ...(a.danger ? { danger: true } : {}), run: () => a.run(note) }))} />}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <time dateTime={start.toISOString()} className="mr-1 text-[12px] text-ink-2">{start.toLocaleString(lang, { weekday: 'short', day: 'numeric', month: 'long', year: start.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
            {slots('noteHeader').map((s) => <Boundary key={s.id}><s.component note={note} /></Boundary>)}
          </div>
          <div className="mt-4 mb-4 flex min-h-8 items-center justify-between gap-3">
            {hasAi ? <Views view={view} news={stay} onChange={(v) => { setStay(false); goWith(id, { view: v === 'ai' ? null : v }) }} /> : <span />}
            <span className="flex items-center gap-2">{failed && <span role="alert" className="text-[12px] text-danger">{t('notes.notSaved')}</span>}{view === 'mine' && !trashed && <OwnVersions noteId={id} />}</span>
          </div>
          <div role={hasAi ? 'tabpanel' : undefined} aria-labelledby={hasAi ? `view-${view}` : undefined} onFocus={() => setTyping(true)}
            // still true when only the window lost the focus: the person comes back to the text
            onBlur={(e) => { if (!e.currentTarget.contains(document.activeElement)) setTyping(false) }}>
            <NoteEditor key={view} note={note} field={view === 'ai' ? 'aiDoc' : 'userDoc'} editable={!trashed && !(view === 'ai' && writing)} label={t(`notes.view.${view}`)}
              placeholder={view === 'ai' ? t(writing ? 'notes.writing' : 'notes.placeholder') : t('notes.placeholder')} onEditor={onEditor} onSaveState={onSaveState} />
          </div>
          {!trashed && slots('noteBelow').map((s) => <Boundary key={s.id}><s.component note={note} /></Boundary>)}
        </Page>
      </div>
      <div className={cx('pointer-events-none absolute inset-x-0 bottom-4 flex justify-center *:pointer-events-auto', panel && 'under-panel min-[861px]:right-[360px]')}>{slots('noteFooter').map((s) => <Boundary key={s.id}><s.component note={note} /></Boundary>)}</div>
      {panel && <aside aria-label={t(panel.label)} className={cx('flex w-[360px] shrink-0 flex-col border-l border-line', 'max-[860px]:relative max-[860px]:z-20 max-[860px]:min-h-0 max-[860px]:w-auto max-[860px]:flex-1 max-[860px]:border-l-0 max-[860px]:bg-bg')}>
        <div className="p-2 pb-0 min-[861px]:hidden"><Button size="sm" variant="ghost" icon={ArrowLeft} onClick={closePanel}>{t('notes.backToNote')}</Button></div>
        <div className="min-h-0 flex-1"><Boundary key={panel.id}><panel.component note={note} /></Boundary></div>
      </aside>}
    </div>
  )
}

function Views({ view, news, onChange }: { view: View; news: boolean; onChange: (v: View) => void }) {
  const { t } = useT()
  return (
    <Tabs id="view" label={t('notes.views')} value={view} onChange={onChange} options={(['ai', 'mine'] as const).map((v) => ({
      value: v, label: t(`notes.view.${v}`), after: news && v === 'ai' && <span aria-hidden className="ml-1.5 inline-block size-1.5 rounded-full bg-accent align-middle" />,
    }))} />
  )
}

/** A title that wraps instead of scrolling. Enter and the down arrow go on to the text. */
function Title({ note, readOnly, onLeave, onSaveState }: { note: NoteDetail; readOnly: boolean; onLeave: () => void; onSaveState: (s: 'saved' | 'failed') => void }) {
  const { t } = useT()
  const id = note.id
  const [save] = useState(() => autosaveFor<{ title: string; seen: number }>(`${id}:title`, (typed) => saveTitle(id, typed)))
  const [value, setValue] = useState(() => save.pending?.value.title ?? note.title)
  const [stored, setStored] = useState(note.title)
  const box = useRef<HTMLTextAreaElement>(null)
  // a title given by the calendar or the model appears unless the person is typing one
  if (note.title !== stored) { setStored(note.title); if (!save.dirty && note.title !== value.trim()) setValue(note.title) }
  useEffect(() => { if (!save.dirty) knowTitle(id, note.title) }, [save, id, note.title])
  useEffect(() => {
    save.onState = onSaveState
    if (save.failed) onSaveState('failed')
    return () => { save.onState = () => {}; void save.flush() }
  }, [save, onSaveState])
  useEffect(() => { if (!note.title && !note.userDoc && !note.aiDoc) box.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <textarea ref={box} rows={1} aria-label={t('notes.title')} value={value} readOnly={readOnly} maxLength={500} placeholder={t('common.untitled')}
      onChange={(e) => { const v = e.target.value.replace(/\s*\n\s*/g, ' '); setValue(v); knowTitle(id, v.trim()); save.change({ title: v.trim(), seen: note.revs?.userDoc ?? 0 }) }} onBlur={() => void save.flush()}
      onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter' || (e.key === 'ArrowDown' && e.currentTarget.selectionStart === value.length)) { e.preventDefault(); onLeave() } }}
      className="field-sizing-content min-w-0 flex-1 resize-none bg-transparent font-serif text-[27px]/9 font-medium outline-none placeholder:text-ink-3" />
  )
}
