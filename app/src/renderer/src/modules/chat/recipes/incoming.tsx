import { useState } from 'react'
import { withoutGaps } from '@shared/recipes'
import { useT } from '../../../core/i18n'
import { Button, Dialog, toast, toastError } from '../../../ui'
import { recipes, type Incoming } from './live'

/** The recipes of a file, whole, before any of them is kept: someone else wrote what they ask, and it is sent in the person's name. */
export function IncomingRecipes({ found, onClose }: { found: Incoming; onClose: () => void }) {
  const { t } = useT()
  const [left, setLeft] = useState<number[]>([])
  const chosen = found.recipes.filter((_, i) => !left.includes(i))
  const add = async () => {
    try { const { added } = await recipes.add({ recipes: chosen }); toast(t('recipe.imported', { n: added })); onClose() } catch (e) { toastError(e) }
  }
  // the buttons come after the last text, so the way to them goes past every one
  return (
    <Dialog open width={600} onClose={onClose} title={t('recipe.coming', { n: found.recipes.length })} description={t('recipe.coming.body')} footer={<>
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!chosen.length} onClick={() => void add()}>{t('recipe.coming.add', { n: chosen.length })}</Button></>}>
      {(found.cleaned > 0 || found.skipped > 0) && <p className="mb-3 text-[12px] text-ink-2">{[found.cleaned ? t('recipe.imported.cleaned', { n: found.cleaned }) : '', found.skipped ? t('recipe.imported.same', { n: found.skipped }) : ''].filter(Boolean).join(' ')}</p>}
      <ul className="space-y-3">
        {found.recipes.map((r, i) => (
          <li key={i} className="rounded-xl border border-line p-3">
            <label className="flex items-center gap-2 text-[13px] font-medium"><input type="checkbox" checked={!left.includes(i)} onChange={(e) => setLeft(e.target.checked ? left.filter((k) => k !== i) : [...left, i])} className="shrink-0 accent-[var(--accent)]" /><span className="min-w-0 break-words">{r.name}</span></label>
            <p className="mt-1 text-[12px] break-words text-ink-2">{[t(`recipe.scope.${r.scope}`), r.description].filter(Boolean).join(' · ')}</p>
            <p className="selectable mt-2 text-[13px]/5 break-words whitespace-pre-wrap">{withoutGaps(r.prompt).map((x, k) => (typeof x === 'string' ? x
              : <span key={k} className="my-1 block rounded-lg bg-fill px-2 text-[12px]/5 text-ink-2">{'lines' in x ? t('recipe.coming.lines', { n: x.lines }) : t('recipe.coming.spaces', { n: x.spaces })}</span>))}</p>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
