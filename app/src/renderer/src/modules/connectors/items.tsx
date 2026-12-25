/** Which action items become tasks. Nothing is picked until the person picks it. */
import { ExternalLink } from 'lucide-react'
import { connectorsContract, type NoteTask } from '@shared/contracts/connectors'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Spinner } from '../../ui'
import { connectors, open } from './common'

export function Items({ noteId, value, onChange }: { noteId: string; value: string[]; onChange: (ids: string[]) => void }) {
  const { t, lang } = useT()
  const items = useQuery(`connectors.tasks:${noteId}`, () => connectors.tasks({ noteId }))
  useEvent(connectorsContract, 'changed', items.reload)
  if (items.error) return <p role="alert" className="text-[12px] text-danger">{items.error.message}</p>
  if (!items.data) return <Spinner />
  if (!items.data.length) return <p className="text-[12px] text-ink-2">{t('connectors.items.none')}</p>
  // only what is on screen counts as picked
  const picked = items.data.filter((item) => value.includes(item.id)).map((item) => item.id)
  const all = picked.length === items.data.length
  const meta = (item: NoteTask) => [item.owner, item.dueAt === null ? '' : new Date(item.dueAt).toLocaleDateString(lang, { dateStyle: 'medium' })].filter(Boolean).join(' · ')
  return (
    <fieldset>
      <legend className="mb-1.5 text-[12px] font-medium text-ink-2">{t('connectors.items')}</legend>
      <Button size="sm" variant="ghost" onClick={() => onChange(all ? [] : items.data!.map((i) => i.id))}>{t(all ? 'connectors.items.clear' : 'connectors.items.all')}</Button>
      <ul className="max-h-44 divide-y divide-line overflow-y-auto rounded-lg border border-line">
        {items.data.map((item) => (
          <li key={item.id} className="px-3 py-2">
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-ink" checked={picked.includes(item.id)}
                onChange={(e) => onChange(e.target.checked ? [...picked, item.id] : picked.filter((id) => id !== item.id))} />
              <span className="min-w-0 text-[13px] break-words">
                {item.title}
                {meta(item) && <span className="block text-[12px] text-ink-2">{meta(item)}</span>}
              </span>
            </label>
            {item.sent.map((s) => (
              <button key={s.url} type="button" onClick={() => open(s.url)} className="mt-1 mr-3 ml-6.5 inline-flex items-center gap-1 text-[12px] text-ink-2 underline hover:text-ink">
                <ExternalLink size={11} />{t(s.unassigned ? 'connectors.items.openUnassigned' : 'connectors.items.open', { name: s.providerName })}
              </button>
            ))}
          </li>
        ))}
      </ul>
    </fieldset>
  )
}
