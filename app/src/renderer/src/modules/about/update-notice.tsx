import { useState } from 'react'
import { ArrowDownToLine, ExternalLink, RotateCw } from 'lucide-react'
import type { UpdateState } from '@shared/contracts/updates'
import { useT } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { Button, Popover, toastError } from '../../ui'
import { useRecording } from '../recording/live'
import { getUpdate, updates, useUpdates } from './updates'

const WEEK = 7 * 86_400_000
const SHOWN: UpdateState['status'][] = ['available', 'downloading', 'ready', 'installing']

/**
 * A new version, said in one quiet line: no window opens, no sound plays, nothing takes the focus. It is not there during a
 * recording, and "Not now" puts it away for a week.
 */
function Notice({ small }: { small?: boolean }) {
  const { t } = useT()
  const state = useUpdates()
  const [later, setLater] = useSetting<number>('updates.laterUntil')
  const recording = useRecording((s) => s.state !== 'idle')
  const [open, setOpen] = useState(false)
  if (!state || recording || !SHOWN.includes(state.status)) return null
  const { status, canInstall, progress, problem } = state
  if (later > Date.now() && status !== 'downloading' && status !== 'installing') return null
  const version = state.latest ?? ''
  const line = status === 'available' ? t('about.updates.notice') : status === 'downloading' ? t('about.updates.notice.downloading', { progress }) : t(`about.updates.notice.${status}`)
  const Icon = status === 'ready' || status === 'installing' ? RotateCw : ArrowDownToLine
  if (status === 'downloading' || status === 'installing') {
    return <p title={line} className={small ? 'no-drag ml-1 flex h-7 items-center gap-1.5 px-2 text-[12px] text-ink-2' : 'flex h-8 items-center gap-2.5 px-2 text-[13px] text-ink-2'}><Icon size={15} aria-hidden /><span className="truncate tabular-nums">{line}</span></p>
  }
  const run = (what: Promise<unknown>) => { what.catch(toastError) }
  const body = status === 'ready' ? 'about.updates.notice.body.ready' : canInstall ? 'about.updates.notice.body' : 'about.updates.notice.body.page'
  return (
    <Popover open={open} onOpenChange={setOpen} className="w-80" trigger={small
      ? <button type="button" aria-label={line} title={line} className="no-drag relative ml-1 flex h-7 w-7 items-center justify-center rounded-lg text-ink-2 hover:bg-fill hover:text-ink"><Icon size={15} aria-hidden /><span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" /></button>
      : <button type="button" className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] text-ink-2 hover:bg-fill hover:text-ink"><Icon size={15} className="shrink-0" aria-hidden /><span className="min-w-0 flex-1 truncate">{line}</span><span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" /></button>}>
      <p className="text-[13px] font-medium">{t(`about.updates.${status}`, { version })}</p>
      <p className="mt-1 text-[12px]/5 text-ink-2">{t(body)}</p>
      {problem && <p role="status" className="mt-2 text-[12px]/5 text-danger">{t(`about.updates.problem.${problem}`)}</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {/* where the app cannot install, the page with the news is the one with the file */}
        {canInstall && status === 'available' && <Button size="sm" variant="ghost" icon={ExternalLink} className="mr-auto" onClick={() => run(updates.openRelease())}>{t('about.updates.notes')}</Button>}
        <Button size="sm" onClick={() => { setOpen(false); run(setLater(Date.now() + WEEK)) }}>{t('about.updates.later')}</Button>
        {status === 'ready' ? <Button size="sm" variant="primary" onClick={() => run(updates.install())}>{t('about.updates.restart')}</Button>
          : <Button size="sm" variant="primary" onClick={() => { setOpen(false); run(getUpdate(state, t)) }}>{t(canInstall ? 'about.updates.get' : 'about.updates.page')}</Button>}
      </div>
    </Popover>
  )
}

export const SidebarUpdate = () => <Notice />
/** while the sidebar is closed */
export const TitleUpdate = () => <Notice small />
