import { useRef, type ReactNode } from 'react'
import { Sparkles } from 'lucide-react'
import type { Run } from '@shared/recipes'
import type { ChatScope, Id } from '@shared/types'
import type { ChatFile } from '@shared/contracts/chat'
import { useT } from '../../core/i18n'
import { go } from '../../core/router'
import { getSetting, useSetting } from '../../core/settings'
import { Button, Spinner, toast, toastError } from '../../ui'
import { providerName, useAiStatus } from '../../ui/ModelPicker'
import { Composer } from './composer'
import { chat, metaOf, MODEL, useFollow, useThread } from './live'
import { Question, Reply } from './message'
import { Waiting } from './outside'

/** One conversation: its messages and the box to go on. Without `threadId` the first question starts one. */
export function Conversation({ threadId, scope, noteId, onThread, extra, reached, below }: { threadId: Id | null; scope: ChatScope; /** the note answers can be added to */ noteId: Id | null; onThread: (id: Id) => void; extra?: ReactNode; /** which notes the next question looks at, over the box */ reached?: ReactNode; /** shown under the box before the first question */ below?: ReactNode }) {
  const { t } = useT()
  const { messages, loading } = useThread(threadId)
  const { status } = useAiStatus()
  const list = useRef<HTMLDivElement>(null)
  const last = messages.at(-1)
  const busy = !!last && metaOf(last).state === 'writing'
  useFollow(list, last)
  const model = () => { const model = getSetting<string>(MODEL); return model ? { model } : {} }
  /** A service that was chosen and cannot be asked is named, since others may be connected. `own`: the model is the one of a recipe. */
  const failed = (e: unknown, asked: string | undefined, own: boolean) => {
    const service = (e as { code?: string }).code === 'ai_not_set' && status?.providers.find((p) => asked?.startsWith(`${p.id}/`))
    if (!service) return toastError(e)
    toast(t(own ? 'chat.gone.recipe' : 'chat.gone', { name: providerName(service.id, t, service.name) }), { tone: 'error', action: { label: t('chat.gone.open'), run: () => go('/settings/ai') } })
  }
  const retry = () => {
    const { model: chosen = '' } = model(), question = messages.findLast((m) => m.role === 'user')
    const recipe = chosen.includes('/') || !question ? undefined : metaOf(question).model
    chat.retry({ id: threadId!, ...model() }).catch((e: unknown) => failed(e, recipe ?? chosen, !!recipe))
  }
  const send = async (text: string, files: ChatFile[], recipe?: Run): Promise<boolean> => {
    // a recipe tied to a folder answers from that folder, in a conversation of its own when this one is about something else
    const other = recipe?.scope && JSON.stringify(recipe.scope) !== JSON.stringify(scope) ? recipe.scope : null
    const how = recipe ? { shown: recipe.shown, typed: recipe.typed, ...(recipe.model ? { model: recipe.model } : {}) } : {}
    try { const r = await chat.send({ ...(threadId && !other ? { threadId } : { scope: other ?? scope }), text, files, ...model(), ...how }); if (r.threadId !== threadId) onThread(r.threadId); return true } catch (e) { failed(e, recipe?.model || model().model, !!recipe?.model); return false }
  }
  // a model chosen here answers even when the one from the settings is gone
  const [chosen = ''] = useSetting<string>(MODEL)
  const connected = status?.providers.filter((p) => p.configured) ?? []
  const usable = !status || status.ready || connected.some((p) => chosen.startsWith(`${p.id}/`))
  const need = connected.length ? 'choose' : 'connect'

  const kind = scope.kind === 'note' ? 'note' : 'all'
  const box = !usable ? <div className="flex flex-col items-center gap-3 px-6 py-4 text-center"><Sparkles size={26} className="text-ink-3" aria-hidden /><p className="text-[13px] text-ink-2">{t(`chat.${need}.body`)}</p><Button variant="primary" onClick={() => go('/settings/ai')}>{t(`chat.${need}`)}</Button></div>
    : <>{reached}<Composer key={threadId ?? 'new'} autoFocus scope={scope} busy={busy} placeholder={t(`chat.ask.${kind}`)} onSend={send} onStop={() => { if (threadId) chat.stop({ id: threadId }).catch(toastError) }} extra={extra} /></>
  const ideas = usable && <div className="flex flex-wrap gap-1.5">{[1, 2, 3].map((n) => <button key={n} type="button" onClick={() => void send(t(`chat.try.${kind}.${n}`), [])} className="rounded-full border border-line px-3 py-1.5 text-left text-[12px]/4 text-ink-2 hover:bg-fill hover:text-ink">{t(`chat.try.${kind}.${n}`)}</button>)}</div>
  if (!threadId && below) return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-[708px] px-6 pt-[12vh] pb-16"><h1 className="mb-1 text-center font-serif text-[27px]/9 font-medium">{t('chat.hello')}</h1><p className="mb-6 text-center text-[13px] text-ink-2">{t('chat.hello.body')}</p>{box}<div className="mt-3">{ideas}</div>{below}</div></div>
  )
  return (
    <div className="flex h-full flex-col">
      <div ref={list} tabIndex={0} role="log" aria-label={t('chat.title')} className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-[708px] px-4 pt-4 pb-6">
        {loading && !messages.length ? <Spinner /> : messages.map((m) => (m.role === 'user' ? <Question key={m.id} m={m} /> : <Reply key={m.id} m={m} last={m === last} noteId={noteId} onRetry={retry} />))}
        {!threadId && <><p className="mt-2 font-medium">{t('chat.hello')}</p><p className="mt-0.5 mb-4 text-[13px] text-ink-2">{t('chat.hello.body')}</p>{ideas}</>}
      </div></div>
      <Waiting asks={last && metaOf(last).asks} />
      <div className="mx-auto w-full max-w-[708px] px-3 pb-3">{box}</div>
    </div>
  )
}
