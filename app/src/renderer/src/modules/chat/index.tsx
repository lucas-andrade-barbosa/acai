import { useState } from 'react'
import { BookMarked, History, MessageCircle, SquarePen } from 'lucide-react'
import { recipesContract } from '@shared/contracts/recipes'
import type { NoteDetail } from '@shared/contracts/notes'
import type { Id } from '@shared/types'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { go } from '../../core/router'
import { Empty, IconButton, Input, Popover, Spinner, toast, toastError } from '../../ui'
import { useAddressScope } from './address'
import { Conversation } from './conversation'
import { chat, useOpen, useThread, useThreads } from './live'
import { RecipeSettings } from './recipes/settings'
import { Reached, ScopePicker } from './scope'
import { toggleChat } from './shortcut'
import { strings } from './strings'
import { ThreadList } from './threads'

function PastChats({ noteId, current, onOpen, onGone }: { noteId?: Id; current: Id | null; onOpen: (id: Id) => void; onGone: (id: Id) => void }) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const { threads, loading } = useThreads({ ...(noteId ? { noteId } : {}), ...(query ? { query } : {}) })
  return (
    <Popover align="end" open={open} onOpenChange={setOpen} className="w-80" trigger={<button type="button" aria-label={t('chat.history')} title={t('chat.history')} className="inline-flex size-7 items-center justify-center rounded-lg text-ink-2 hover:bg-fill hover:text-ink"><History size={16} aria-hidden /></button>}>
      <Input autoFocus aria-label={t('chat.history.find')} placeholder={t('chat.history.find')} value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className="mt-2 max-h-80 overflow-y-auto">{loading ? <Spinner /> : threads.length ? <ThreadList threads={threads} current={current} onOpen={(id) => { setOpen(false); onOpen(id) }} onGone={onGone} /> : <p className="p-2 text-[12px] text-ink-2">{t('chat.history.empty')}</p>}</div>
    </Popover>
  )
}

/** Beside a note: questions about it, going on where the last conversation about it stopped. */
function NoteChat({ note }: { note: NoteDetail }) {
  const { t } = useT()
  const { threads, loading } = useThreads({ noteId: note.id, limit: 1 })
  const chosen = useOpen((s) => s[note.id])
  const current = chosen === undefined ? threads[0]?.id ?? null : chosen
  const show = (id: Id | null) => useOpen.setState({ [note.id]: id })
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line pr-2 pl-4">
        <h2 className="flex-1 truncate text-[13px] font-semibold">{t('chat.panel')}</h2>
        <IconButton icon={SquarePen} label={t('chat.new')} disabled={!current} onClick={() => show(null)} />
        <PastChats noteId={note.id} current={current} onOpen={show} onGone={(id) => { if (id === current) show(null) }} />
      </header>
      <div className="min-h-0 flex-1">{chosen === undefined && loading ? <div className="p-4"><Spinner /></div> : <Conversation threadId={current} scope={{ kind: 'note', noteId: note.id }} noteId={note.id} onThread={show} />}</div>
    </div>
  )
}

function NewChat() {
  const { t } = useT()
  const [scope, setScope] = useAddressScope()
  const { threads } = useThreads({ limit: 12 })
  const open = (id: Id) => go(`/chat/${id}`)
  return <Conversation threadId={null} scope={scope} noteId={null} onThread={open} reached={<Reached scope={scope} />} extra={<ScopePicker scope={scope} onChange={setScope} />}
    below={threads.length ? <section className="mt-10"><h2 className="mb-1 px-2 text-[12px] font-medium text-ink-3">{t('chat.recent')}</h2><ThreadList threads={threads} onOpen={open} /></section> : <span />} />
}
function OneChat({ params }: { params: Record<string, string> }) {
  const { t } = useT()
  const id = params.id!
  const { thread, error } = useThread(id)
  if (error) return <Empty icon={MessageCircle} title={t('error.chat_not_found')} />
  if (!thread) return <div className="p-8"><Spinner /></div>
  return (
    <div className="flex h-full flex-col">
      <header className="mx-auto flex h-9 w-full max-w-[708px] shrink-0 items-center gap-0.5 px-4">
        <h1 className="min-w-0 flex-1 truncate text-[14px] font-semibold">{thread.title}</h1>
        <IconButton icon={SquarePen} label={t('chat.new')} onClick={() => go('/chat')} />
        <PastChats current={id} onOpen={(x) => go(`/chat/${x}`)} onGone={(x) => { if (x === id) go('/chat') }} />
      </header>
      <div className="min-h-0 flex-1"><Conversation key={id} threadId={id} scope={thread.scope} noteId={thread.scope.kind === 'note' ? thread.scope.noteId : null} onThread={(x) => go(`/chat/${x}`)} reached={<Reached scope={thread.scope} />} extra={<ScopePicker scope={thread.scope} onChange={(scope) => { chat.setScope({ id, scope }).catch(toastError) }} />} /></div>
    </div>
  )
}

/** Says when the recipe that runs after a meeting has answered, or why it could not. */
function RecipeNews() {
  const { t } = useT()
  useEvent(recipesContract, 'ran', ({ noteId, threadId, name, error }) => {
    const see = () => { if (threadId) useOpen.setState({ [noteId]: threadId }); go(`/note/${noteId}?panel=chat`) }
    const why = error && t(`error.${error}`)
    toast(error ? t('recipe.ran.not', { name, why: why === `error.${error}` ? '' : why! }).trim() : t('recipe.ran', { name }), { ms: 12_000, ...(error ? { tone: 'error' } : {}), action: { label: t('recipe.see'), run: see } })
  })
  return null
}

export default defineUi({
  id: 'chat',
  routes: [{ path: '/chat', component: NewChat }, { path: '/chat/:id', component: OneChat }],
  nav: [{ id: 'chat', label: 'chat.title', icon: MessageCircle, path: '/chat', order: 20 }],
  commands: [{ id: 'chat.new', label: 'chat.new', icon: SquarePen, run: () => go('/chat') },
    // Ctrl+J unless the person chose other keys: the main side lists it under this id among the shortcuts
    { id: 'chat.toggle', label: 'chat.shortcut', icon: MessageCircle, shortcut: 'Ctrl+J', overPalette: true, run: toggleChat }],
  notePanels: [{ id: 'chat', label: 'chat.panel', icon: MessageCircle, order: 20, component: NoteChat }],
  settings: [{ id: 'recipes', label: 'recipe.title', icon: BookMarked, order: 12, group: 'app', component: RecipeSettings }],
  slots: { overlay: { order: 10, component: RecipeNews } },
  strings,
})
