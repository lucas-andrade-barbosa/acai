import { useState } from 'react'
import { shareContract, type LinkQuestions, type NoteShare } from '@shared/contracts/share'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Select, toast, toastError } from '../../ui'
import { share } from './state'

/** Who can ask an AI service about the note on its page, in the same words as that page. Saved on its own, apart from the link. */
export function QuestionsForm({ state, save }: { state: LinkQuestions; save: (who: LinkQuestions['who']) => Promise<void> }) {
  const { t } = useT()
  const attention = state.changed || state.off
  const [open, setOpen] = useState(attention)
  const [picked, setPicked] = useState<LinkQuestions['who'] | null>(null)
  const [busy, setBusy] = useState(false)
  // a change made elsewhere shows as it is, not as what was picked here before it; the form itself stays, open and with the focus
  const now = [state.agreed, state.who, state.changed, state.off, ...state.choices].join(' ')
  const [seen, setSeen] = useState(now)
  if (now !== seen) {
    setSeen(now)
    setPicked(null)
    if (attention) setOpen(true)
  }
  const who = picked ?? state.who
  const idle = busy || (who === state.who && !state.changed)
  const names = { service: state.service, workspace: state.workspace }
  return (
    <details className="rounded-lg border border-line px-3 py-2" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-[13px] font-medium">{t('share.questions.link')}: {t(`share.questions.who.${state.who}`)}</summary>
      <div className="mt-2 space-y-2 text-[12px] text-ink-2">
        {state.changed && <p role="status" className="text-danger">{t('share.questions.link.changed', names)}</p>}
        {state.off ? state.who !== 'none' && <p role="status">{t('share.questions.link.off')}</p> : <>
          <p>{t('share.questions.link.about', names)}</p>
          <p>{t('share.questions.link.sent', names)} {t(state.transcript ? 'share.questions.link.sent.transcript' : 'share.questions.link.sent.no_transcript')}</p>
          <p>{t('share.questions.link.limits', state.limits)}</p>
        </>}
        <p className="pt-1 text-[13px] font-medium text-ink" aria-hidden>{t('share.questions.link.who')}</p>
        <div className="flex flex-wrap items-center justify-between gap-2 text-ink">
          <Select label={t('share.questions.link.who')} value={who} onChange={setPicked} options={[...new Set([...state.choices, state.who])].map((value) => ({ value, label: t(`share.questions.who.${value}`) }))} />
          {/* not `disabled`, which would drop the focus of whoever has just pressed it */}
          <Button size="sm" aria-disabled={idle} className="aria-disabled:cursor-default aria-disabled:opacity-40" aria-label={`${t('common.save')}: ${t('share.questions.link.who')}`}
            onClick={() => { if (!idle) { setBusy(true); void save(who).finally(() => { setBusy(false); setPicked(null) }) } }}>{t('common.save')}</Button>
        </div>
      </div>
    </details>
  )
}

/** Nothing of one link is carried over to another. */
export function Questions({ link }: { link: NoteShare }) { return link.url ? <OfLink key={link.id} link={link} /> : null }

function OfLink({ link }: { link: NoteShare }) {
  const { t } = useT()
  const { noteId, id: linkId } = link
  const ready = link.confirmed && !link.pendingRemoval && !link.signedOut
  const q = useQuery(ready ? `share-questions:${linkId}` : null, () => share.questions({ noteId, linkId }))
  useEvent(shareContract, 'shareChanged', (e) => { if (e.noteId === noteId) q.reload() })
  useEvent(shareContract, 'changed', q.reload)
  const [failed, setFailed] = useState(false)
  /** closed here while the service is off: the server has nothing more to say, but the form does not vanish from under the person */
  const [closed, setClosed] = useState<LinkQuestions | null>(null)
  const state = q.data ?? closed
  const save = async (who: LinkQuestions['who']): Promise<void> => {
    if (!state) return
    try {
      const left = await share.setQuestions({ noteId, linkId, who, agreed: state.agreed })
      setClosed(left ? null : { ...state, who: 'none', choices: ['none'], changed: false, off: true })
      setFailed(false)
      toast(t('share.questions.link.saved'))
    } catch (e) {
      setFailed(true)
      toastError(e)
    }
    q.reload()
  }
  // questions may be open: not knowing must not look like nobody can ask
  const unknown = !ready || !!q.error
  if (!unknown && !state) return null
  return (
    <div className="space-y-2">
      {unknown && !failed && <p role="status" className="text-[12px] text-ink-2">{t('share.questions.unknown')}</p>}
      {failed && <p role="alert" className="text-[12px] text-danger">{t('share.questions.notSaved')}</p>}
      {/* after a save that failed the form stays, to try again */}
      {state && (!unknown || (ready && failed)) && <QuestionsForm state={state} save={save} />}
    </div>
  )
}
