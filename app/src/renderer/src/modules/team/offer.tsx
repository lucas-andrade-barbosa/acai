import { useState } from 'react'
import { Users } from 'lucide-react'
import type { OfferKind, TeamState } from '@shared/contracts/team'
import { useT } from '../../core/i18n'
import type { OwnText } from '../../core/module'
import { useQuery } from '../../core/query'
import { Button, Dialog, IconButton, Select, Spinner, toast, toastError } from '../../ui'
import { removeOffer, team, useTeam } from './live'

/** Beside a text of one's own: offers it, and shows that it is offered. Not there for whoever has nobody to offer it to. */
export function OfferButton({ kind, item }: { kind: OfferKind; item: OwnText }) {
  const { t } = useT()
  const now = useTeam()
  const [open, setOpen] = useState(false)
  const offered = now?.offers.some((o) => o.mine && o.kind === kind && o.itemId === item.id) ?? false
  const may = now?.state === 'ready' && !item.builtin && now.workspaces.some((w) => w.role !== 'viewer')
  if (!now || (!may && !open)) return null
  return <>
    <IconButton icon={Users} active={offered} className={offered ? '[&_svg]:text-accent' : undefined} label={t(offered ? 'team.offered.of' : 'team.offer.of', { name: item.name })} onClick={() => setOpen(true)} />
    {open && <OfferDialog kind={kind} item={item} now={now} onClose={() => setOpen(false)} />}
  </>
}

function OfferDialog({ kind, item, now, onClose }: { kind: OfferKind; item: OwnText; now: TeamState; onClose: () => void }) {
  const { t, lang } = useT()
  const places = now.workspaces.filter((w) => w.role !== 'viewer')
  const mine = now.offers.filter((o) => o.mine && o.kind === kind && o.itemId === item.id)
  const [workspaceId, setWorkspace] = useState(() => mine[0]?.workspaceId ?? places[0]?.id ?? '')
  const old = mine.find((o) => o.workspaceId === workspaceId)
  // what was chosen here for this workspace; until then, what the server has
  const [chosen, setChosen] = useState<{ audience: 'workspace' | 'groups'; groups: string[] } | null>(null)
  const { audience, groups } = chosen ?? { audience: old?.audience ?? 'workspace', groups: old?.groups ?? [] }
  const [busy, setBusy] = useState(false)
  const known = useQuery(workspaceId || null, () => team.groups({ workspaceId }))
  // a group that is gone cannot be ticked off, so it is not sent again
  const picked = groups.filter((id) => known.data?.some((g) => g.id === id))
  const ready = !!workspaceId && (audience === 'workspace' || picked.length > 0)
  const send = async () => {
    setBusy(true)
    try { await team.offer({ kind, itemId: item.id, workspaceId, audience, groups: audience === 'groups' ? picked : [], revision: old?.revision ?? 0 }); toast(t('team.offer.done')); onClose() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={t('team.offer.title')} description={t('team.offer.about', { name: item.name })} footer={<>
      {old && <Button variant="danger" className="mr-auto" disabled={busy} onClick={() => void removeOffer(old).then((gone) => { if (gone) onClose() })}>{t('team.remove')}</Button>}
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!ready || busy} onClick={() => void send()}>{t(old ? 'team.offer.update' : 'team.offer')}</Button></>}>
      <div className="space-y-4">
        {places.length > 1 && <div className="space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{t('team.workspace')}</span>
          <Select label={t('team.workspace')} className="w-full" value={workspaceId} onChange={(id) => { setWorkspace(id); setChosen(null) }} options={places.map((w) => ({ value: w.id, label: w.name }))} /></div>}
        <div className="space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{t('team.who')}</span>
          <Select label={t('team.who')} className="w-full" value={audience} onChange={(a) => setChosen({ audience: a, groups })} options={(['workspace', 'groups'] as const).map((a) => ({ value: a, label: t(`team.who.${a}`) }))} /></div>
        {audience === 'groups' && (known.loading ? <Spinner /> : known.error ? <p role="alert" className="text-[13px] text-danger">{t('team.offline')} <Button size="sm" onClick={known.reload}>{t('team.retry')}</Button></p>
          : !known.data?.length ? <p className="text-[13px] text-ink-2">{t('team.groups.none')}</p>
          : <fieldset><legend className="mb-1.5 text-[12px] font-medium text-ink-2">{t('team.groups')}</legend><ul className="max-h-56 space-y-1 overflow-y-auto">{known.data.map((g) => (
            <li key={g.id}><label className="flex items-center gap-2 text-[13px]"><input type="checkbox" className="shrink-0 accent-[var(--accent)]" checked={groups.includes(g.id)} onChange={(e) => setChosen({ audience, groups: e.target.checked ? [...groups, g.id] : groups.filter((x) => x !== g.id) })} />
              <span className="min-w-0 break-words">{g.name}</span><span className="shrink-0 text-[12px] text-ink-3">{t('team.groups.people', { n: g.people.length })}</span></label></li>))}</ul></fieldset>)}
        {old && <p className="text-[12px] text-ink-2">{[t('team.now', { date: new Date(old.createdAt).toLocaleDateString(lang) }), old.differs ? t('team.now.differs') : '', old.audience === 'groups' && !old.groups?.length ? t('team.now.nobody') : ''].filter(Boolean).join(' ')}</p>}
      </div>
    </Dialog>
  )
}
