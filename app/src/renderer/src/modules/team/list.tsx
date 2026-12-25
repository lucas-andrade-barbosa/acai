import { useState } from 'react'
import type { OfferKind, TeamOffer } from '@shared/contracts/team'
import { useT } from '../../core/i18n'
import { Button, Row, Section } from '../../ui'
import { reload, removeOffer, useTeam } from './live'
import { ReadDialog } from './read'

/** Under one's own templates or recipes: what is offered on the server. Without an account there, nothing is shown. */
export function TeamList({ kind }: { kind: OfferKind }) {
  const { t } = useT()
  const now = useTeam()
  const [reading, setReading] = useState<TeamOffer | null>(null)
  if (!now || now.state === 'none') return null
  const list = now.offers.filter((o) => o.kind === kind)
  const place = (o: TeamOffer) => (now.workspaces.length > 1 ? now.workspaces.find((w) => w.id === o.workspaceId)?.name : '')
  // the marks keep a name written from right to left from moving the words around it
  const about = (o: TeamOffer) => [
    o.mine ? t('team.mine') : t('team.from', { name: `\u2068${o.owner}\u2069` }), place(o), o.audience === 'groups' ? t('team.toGroups') : '',
    o.mine && (o.differs === null ? t('team.gone') : o.differs ? t('team.differs') : ''), o.copy && t(o.copy.newer ? 'team.newer' : 'team.taken'),
  ].filter(Boolean).join(' · ')
  return (
    <Section title={t('team.title')} description={t(`team.about.${kind}`)}>
      {now.state !== 'ready' ? <div className="flex flex-wrap items-center justify-between gap-2 p-4 text-[13px] text-ink-2"><p>{t(`team.${now.state}`)}</p><Button size="sm" onClick={reload}>{t('team.retry')}</Button></div>
        : !list.length ? <p className="p-4 text-[13px] text-ink-2">{t('team.empty')}</p>
        : list.map((o) => (
          <Row key={o.id} label={o.name} hint={about(o)}>
            {!o.mine && <Button size="sm" variant={o.copy?.newer ? 'primary' : undefined} aria-label={t('team.see.of', { name: o.name })} onClick={() => setReading(o)}>{t(o.copy?.newer ? 'team.seeNewer' : 'team.see')}</Button>}
            {o.removable && <Button size="sm" variant="ghost" aria-label={t('team.remove.of', { name: o.name })} onClick={() => void removeOffer(o)}>{t('team.remove')}</Button>}
          </Row>
        ))}
      {reading && <ReadDialog offer={reading} onClose={() => setReading(null)} />}
    </Section>
  )
}
