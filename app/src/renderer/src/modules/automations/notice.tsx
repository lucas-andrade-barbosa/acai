/** During a recording: what became of the notice that the person's automations post. */
import { automationsContract, type NoticePost } from '@shared/contracts/automations'
import { connectorsContract } from '@shared/contracts/connectors'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useReason } from '../connectors/common'

const automations = client(automationsContract)

/** `since`: when the recording that is going on began. What failed in an earlier one is no news now. */
export function useNoticePosts(noteId: string, since: number | null): NoticePost[] {
  const query = useQuery(`automations.notices:${noteId}`, () => automations.notices({ noteId }))
  useEvent(automationsContract, 'changed', query.reload)
  useEvent(connectorsContract, 'changed', query.reload)
  return (query.data ?? []).filter((p) => p.status !== 'failed' || !earlier(p, since))
}
const earlier = (p: NoticePost, since: number | null): boolean => since !== null && p.at < since
/** As far as the service says. */
const gone = (p: NoticePost): boolean => p.status === 'posted' || p.status === 'sent'
/** Whether people may not know what they should: it was not posted for this recording, may not have been, or did not say that the sound is kept. */
export const untold = (p: NoticePost, since: number | null, keeping: boolean): boolean => p.status === 'failed' || p.status === 'unsure' || (gone(p) && (earlier(p, since) || (keeping && !p.sound)))

/** Says where it was posted and when, or that the service took it, which is all the app knows: not that anyone read it. */
export function NoticePosts({ posts, since, keeping }: { posts: NoticePost[]; since: number | null; keeping: boolean }) {
  const { t, lang } = useT()
  const reason = useReason()
  if (!posts.length) return null
  const say = (p: NoticePost): string => {
    const before = earlier(p, since)
    const at = new Date(p.at).toLocaleString(lang, { ...(before ? { day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit' })
    const said = t(gone(p) && before ? `automations.notice.${p.status}.before` : `automations.notice.${p.status}`, { place: p.place, service: p.service, at })
    return [said, p.status === 'failed' && reason(p.errorCode, p.errorMessage), gone(p) && keeping && !p.sound && t('automations.notice.noSound')].filter(Boolean).join(' ')
  }
  return <ul aria-label={t('automations.notice')} className="space-y-0.5 pr-1.5">{posts.map((p) => <li key={p.id} role={untold(p, since, keeping) ? 'alert' : 'status'} className={untold(p, since, keeping) ? 'text-danger' : 'text-ink-2'}>{say(p)}</li>)}</ul>
}
