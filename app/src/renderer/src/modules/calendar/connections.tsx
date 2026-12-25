/** The calendar on the Connections page: the same ways of connecting as in the settings, one service at a time. */
import { useEffect, useState } from 'react'
import { accessEnded, calendarContract, type CalendarAccount } from '@shared/contracts/calendar'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import type { Connectable, ConnectionGroup } from '../../core/module'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, Dialog } from '../../ui'
import { ByAddress } from './connect'
import { CalendarGuide } from './guide'
import { SignInButtons, useSignInStatus } from './sign-in'
import type { Service } from './sign-in-state'

const calendar = client(calendarContract)

type Way = Service | 'link'
const WAYS: Way[] = ['google', 'microsoft', 'link']
const WORDS: Record<Way, string> = {
  google: 'google gmail agenda calendário calendar',
  microsoft: 'microsoft outlook office 365 hotmail teams agenda calendário calendar',
  link: 'link endereço address ics arquivo file icloud apple agenda calendário calendar',
}
const of = (way: Way) => (a: CalendarAccount): boolean => (way === 'link' ? (a.kind === 'ics' || a.kind === 'file') && !a.service : a.kind === way || a.service === way)

/** Closes by itself once there is one account more than when it opened. */
function Connect({ way, count, onGuide, onClose }: { way: Way; count: number; onGuide: (service: Service) => void; onClose: () => void }) {
  const { t } = useT()
  const status = useSignInStatus()
  const [before] = useState(count)
  useEffect(() => { if (count > before) onClose() }, [count, before, onClose])
  if (!status.data) return null
  const service = way === 'link' ? null : way
  const address = <ByAddress status={status.data} only={service} onGuide={onGuide} />
  return (
    <Dialog open onClose={onClose} title={t(`calendar.conn.${way}`)} width={560} footer={<Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>}>
      {service ? (
        <div className="space-y-4">
          <SignInButtons status={{ ...status.data, ...(service === 'google' ? { microsoft: { ...status.data.microsoft, ready: false } } : { google: { ...status.data.google, ready: false } }) }} />
          <details>
            <summary className="mb-4 cursor-pointer text-[13px] text-ink-2">{t('calendar.otherWay')}</summary>
            {address}
          </details>
        </div>
      ) : address}
    </Dialog>
  )
}

function useConnections(): ReturnType<ConnectionGroup['useConnections']> {
  const { t } = useT()
  const status = useSignInStatus()
  const accounts = useQuery('calendar.connections.accounts', () => calendar.accounts())
  useEvent(calendarContract, 'changed', accounts.reload)
  const [open, setOpen] = useState<Way | null>(null)
  const [guide, setGuide] = useState<Service | null>(null)
  const items = status.data && accounts.data && WAYS.map((way): Connectable => {
    const mine = accounts.data!.filter(of(way))
    const broken = mine.filter((a) => a.error)
    const ended = broken.some((a) => accessEnded(a.error))
    return {
      id: way, name: t(`calendar.conn.${way}`), words: WORDS[way],
      description: t(way === 'link' ? 'calendar.conn.link.hint' : status.data![way].ready ? 'calendar.conn.signIn.hint' : 'calendar.conn.address.hint'),
      connected: mine.length ? t(ended ? 'calendar.conn.ended' : broken.length ? 'calendar.conn.error' : 'calendar.signedIn', { name: (broken.length ? broken : mine).map((a) => a.name).join(', ') }) : null,
      problem: !!broken.length,
      button: t(mine.length ? 'calendar.conn.manage' : 'calendar.conn.connect'),
      // with no sign-in button for it, the guide is the way
      open: () => (mine.length ? go('/settings/calendar') : way !== 'link' && !status.data![way].ready ? setGuide(way) : setOpen(way)),
    }
  })
  // any account more: a Google address typed in the link's dialog is listed under Google
  const count = accounts.data?.length ?? 0
  const dialog = <>
    {open && <Connect key={open} way={open} count={count} onGuide={(service) => { setOpen(null); setGuide(service) }} onClose={() => setOpen(null)} />}
    {guide && <CalendarGuide service={guide} onClose={() => setGuide(null)} />}
  </>
  return { items, dialog, failed: !items && !!(status.error || accounts.error) }
}

export const calendarConnections: ConnectionGroup = { id: 'agenda', order: 10, label: 'calendar.conn.group', chip: 'calendar.conn.group', useConnections }
