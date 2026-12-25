/** The notice for the people in a meeting, before it: in the description the person sees, or to copy where that cannot be changed. */
import { Copy, Megaphone, X } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { Button, toast, toastError } from '../../ui'
import { useNotice, useNoticeWordings } from '../privacy/notice'

const app = client(appContract)
/** the longest description an event may have */
export const MOST = 8000

const words = (text: string): string => text.trim().split(/\s+/).join(' ')
/** The notices wherever they are in the text, in any of these wordings and as whole words. Calendars may break the lines in other places. */
function inside(wordings: string[]): RegExp {
  // the longest first: one may be the beginning of another
  const all = wordings.map(words).filter(Boolean).sort((a, b) => b.length - a.length).map((w) => {
    const any = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
    return `${/^[\p{L}\p{N}]/u.test(w) ? '(?<![\\p{L}\\p{N}])' : ''}${any}${/[\p{L}\p{N}]$/u.test(w) ? '(?![\\p{L}\\p{N}])' : ''}`
  })
  return new RegExp(all.length ? `(\\r?\\n\\r?\\n)?(?:${all.join('|')})` : '(?!)', 'gu')
}
/** `current`: the notice as it is today and nothing else; `old`: one is there that says something else. */
export function noticeIn(description: string, notice: string, wordings: string[]): 'none' | 'old' | 'current' {
  const found = description.match(inside([notice, ...wordings]))
  return !found ? 'none' : found.length === 1 && words(found[0]) === words(notice) ? 'current' : 'old'
}
/** In the place of an older one, or after what is there. Null when it does not fit; never twice. */
export function withNotice(description: string, notice: string, wordings: string[]): string | null {
  const is = noticeIn(description, notice, wordings)
  if (is === 'current') return description
  let put = false
  const all = is === 'old'
    ? description.replace(inside([notice, ...wordings]), (_, gap: string | undefined) => { if (put) return ''; put = true; return `${gap ?? ''}${notice}` })
    : description.trim() ? `${description}\n\n${notice}` : notice
  return all.length <= MOST ? all : null
}
export const withoutNotice = (description: string, wordings: string[]): string => description.replace(inside(wordings), '')

/** Puts the notice into the description on screen, or takes it out. Only the button that creates or saves the event sends it. */
export function NoticeButton({ description, onChange }: { description: string; onChange: (description: string) => void }) {
  const { t } = useT()
  const { text } = useNotice({ event: true })
  const wordings = useNoticeWordings()
  const is = noticeIn(description, text, wordings)
  const next = withNotice(description, text, wordings)
  return (
    <>
      {is !== 'current' && <Button size="sm" variant="ghost" icon={Megaphone} disabled={next === null} onClick={() => { if (next !== null) onChange(next) }}>{t(is === 'old' ? 'calendar.notice.update' : 'calendar.notice.add')}</Button>}
      {is !== 'none' && <Button size="sm" variant="ghost" icon={X} onClick={() => onChange(withoutNotice(description, wordings))}>{t('calendar.notice.remove')}</Button>}
      {is === 'old' && next !== null && <span className="block text-[12px] text-ink-3">{t('calendar.notice.old')}</span>}
      {next === null && <span className="block text-[12px] text-ink-3">{t('calendar.notice.long')}</span>}
    </>
  )
}

/** For an event Açaí cannot write the description of. */
export function CopyNotice() {
  const { t } = useT()
  const { text, added } = useNotice({ event: true })
  return (
    <div className="space-y-1">
      <Button size="sm" variant="ghost" icon={Copy} onClick={() => { app.copy({ text }).then(() => toast(t('common.copied')), toastError) }}>{t('calendar.notice.copy')}</Button>
      <p className="text-[12px] text-ink-3">{t('calendar.notice.copy.hint')}{added && ` ${t('privacy.consent.added', { sentence: added })}`}</p>
    </div>
  )
}
