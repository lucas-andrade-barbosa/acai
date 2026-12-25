import { useState, type ReactNode } from 'react'
import type { OfferRead, TeamOffer } from '@shared/contracts/team'
import { withoutGaps } from '@shared/recipes'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Spinner, toast, toastError } from '../../ui'
import { team } from './live'

/** A colleague's text, whole, before it is kept: it will be sent to the AI in the person's name. The buttons come after all of it. */
export function ReadDialog({ offer, onClose }: { offer: TeamOffer; onClose: () => void }) {
  const { t } = useT()
  const { data: o, error } = useQuery(offer.id, () => team.read({ id: offer.id }))
  const [busy, setBusy] = useState(false)
  const take = async (as: 'new' | 'replace') => {
    setBusy(true)
    try { const { name } = await team.take({ id: offer.id, version: o!.version, as }); toast(t('team.take.done', { name })); onClose() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  // a copy that says the same already has nothing to be replaced with
  const behind = !!o?.copy && (o.copy.changed || o.copy.newer)
  return (
    <Dialog open width={600} onClose={onClose} title={o?.name ?? offer.name} description={t('team.read.about', { name: `\u2068${o ? `${o.owner} (${o.ownerEmail})` : offer.owner}\u2069` })} footer={<>
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
      {o?.copy && <Button disabled={busy} onClick={() => void take('new')}>{t('team.take.another')}</Button>}
      {o && (!o.copy || behind) && <Button variant="primary" disabled={busy} onClick={() => void take(o.copy ? 'replace' : 'new')}>{t(o.copy ? 'team.take.replace' : 'team.take')}</Button>}</>}>
      {error ? <p role="alert" className="text-[13px] text-danger">{t('team.read.failed')}</p> : !o ? <Spinner /> : <>
        {o.cleaned && <p className="mb-3 text-[12px] text-ink-2">{t('team.read.cleaned')}</p>}
        <Whole offer={o} />
        {o.copy && (o.copy.changed || o.copy.runs) && <p role="note" className="mt-4 rounded-xl bg-fill p-3 text-[13px]">{[o.copy.changed ? t('team.read.changed', { name: o.copy.name }) : '', o.copy.runs ? t('team.read.runs') : ''].filter(Boolean).join(' ')}</p>}
      </>}
    </Dialog>
  )
}

function Whole({ offer: o }: { offer: OfferRead }) {
  const { t, lang } = useT()
  if (o.kind === 'recipe') return <>
    <p className="text-[12px] break-words text-ink-2">{[t(`recipe.scope.${o.text.scope}`), o.text.description].filter(Boolean).join(' · ')}</p>
    <Part title={t('team.read.prompt')}><Text>{o.text.prompt}</Text></Part>
  </>
  const { context, sections, style: { length, shape, tone, language } } = o.text
  const how = [length && t(`style.length.${length}`), shape && t(`style.shape.${shape}`), tone && t(`style.tone.${tone}`),
    language === undefined ? '' : language ? t('style.in', { name: new Intl.DisplayNames(lang, { type: 'language', fallback: 'code' }).of(language) ?? language }) : t('style.meeting')].filter(Boolean).join(', ')
  return <>
    {!context.trim() && !sections.length && !how && <p className="text-[13px] text-ink-2">{t('team.read.empty')}</p>}
    {context.trim() && <Part title={t('team.read.context')}><Text>{context}</Text></Part>}
    {sections.length > 0 && <Part title={t('team.read.sections')}><ol className="space-y-2">{sections.map((s, i) => <li key={i} className="rounded-xl border border-line p-3"><Text className="font-medium">{s.title}</Text>{s.instructions.trim() && <Text>{s.instructions}</Text>}</li>)}</ol></Part>}
    {how && <Part title={t('team.read.style')}><p className="text-[13px]">{how}</p></Part>}
  </>
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="mt-3 first:mt-0"><h3 className="mb-1 text-[12px] font-medium text-ink-2">{title}</h3>{children}</section>

/** As it is, but a long gap is said instead of drawn: what comes after it must not be missed. */
function Text({ children, className = '' }: { children: string; className?: string }) {
  const { t } = useT()
  return <p className={`selectable text-[13px]/5 break-words whitespace-pre-wrap ${className}`}>{withoutGaps(children).map((x, k) => (typeof x === 'string' ? x
    : <span key={k} className="my-1 block rounded-lg bg-fill px-2 text-[12px]/5 text-ink-2">{'lines' in x ? t('team.read.lines', { n: x.lines }) : t('team.read.spaces', { n: x.spaces })}</span>))}</p>
}
