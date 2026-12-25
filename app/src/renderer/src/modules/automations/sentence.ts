import type { Include, ProviderInfo } from '@shared/contracts/connectors'
import type { Lang } from '../../core/i18n'

type T = (key: string, vars?: Record<string, string | number>) => string

/**
 * What a rule sends and to whom, in plain words. It names all that leaves, also what goes whichever parts were chosen
 * (title, date, and folder or tag names where the service gets them) and what is done with the participants' addresses.
 */
export function sentence(t: T, lang: Lang, where: string, { people, also, events = false }: Pick<ProviderInfo['actions'][number], 'people' | 'also'> & { events?: boolean }, include: Include): string {
  const text = include.summary || include.notes
  const items = [
    ...(events ? [t('automations.goes.title'), t('automations.goes.ids')] : [t('automations.goes.title'), t('automations.goes.date')]),
    // action items are part of the text: with neither summary nor notes there are none
    ...also.filter((x) => x !== 'tasks' || text).map((x) => t(`automations.goes.${x}`)),
    ...(['summary', 'notes', 'transcript'] as const).filter((p) => include[p]).map((p) => t(`automations.goes.${p}`)),
    ...(include.people ? [t(people === 'sent' ? 'automations.goes.peopleAndEmails' : 'automations.goes.people')] : []),
  ]
  const whom = include.people ? (people === 'to' || people === 'lookup' ? t(`automations.people.${people}`) : '') : t(people === 'to' ? 'automations.people.nobody' : 'automations.people.off')
  return [t('automations.goes', { where, items: new Intl.ListFormat(lang, { type: 'conjunction' }).format(items) }), whom].filter(Boolean).join(' ')
}
