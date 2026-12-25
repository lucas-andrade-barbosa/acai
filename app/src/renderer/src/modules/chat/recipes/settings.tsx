import { useRef, useState } from 'react'
import { Copy, Download, MoreHorizontal, Plus, Trash2, Undo2, Upload, X } from 'lucide-react'
import { MOST_AFTER } from '@shared/contracts/recipes'
import { runsAlone, slashOf } from '@shared/recipes'
import type { Recipe } from '@shared/types'
import { useT } from '../../../core/i18n'
import { slots } from '../../../core/registry'
import { Boundary, Button, IconButton, Menu, Row, Section, Select, Spinner, toastError } from '../../../ui'
import { serviceAndModel, useAiStatus } from '../../../ui/ModelPicker'
import { RecipeEditor } from './editor'
import { IncomingRecipes } from './incoming'
import { copyOf, draftOf, exportRecipes, readRecipes, recipes, removeRecipe, useAfter, useRecipes, type Draft, type Incoming } from './live'

export function RecipeSettings() {
  const { t } = useT()
  const { list, missing, loading } = useRecipes()
  const { status } = useAiStatus()
  const { after, setAfter, goesTo, ask } = useAfter()
  const [open, setOpen] = useState<{ start: Draft; was?: Recipe } | null>(null)
  const [found, setFound] = useState<Incoming | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const alone = list.filter(runsAlone)
  const mine = list.filter((r) => !r.builtin)
  const chosen = after.flatMap((id) => alone.find((r) => r.id === id) ?? []), others = alone.filter((r) => !after.includes(r.id))
  const choose = async (id: string) => {
    const r = alone.find((x) => x.id === id)
    if (r && await ask(r.name, r.model)) setAfter([...chosen.map((x) => x.id), id])
  }
  return (
    <>
      <Section title={t('recipe.after')} description={t('recipe.after.body')}>
        {chosen.map((r) => (
          <Row key={r.id} label={r.name} hint={goesTo(r.model)}><IconButton icon={X} label={t('recipe.after.off', { name: r.name })} onClick={() => setAfter(chosen.filter((x) => x.id !== r.id).map((x) => x.id))} /></Row>
        ))}
        {chosen.length >= MOST_AFTER ? <p className="px-4 py-3 text-[12px] text-ink-2">{t('recipe.after.full', { n: MOST_AFTER })}</p> : others.length > 0 && (
          <Row label={t(chosen.length ? 'recipe.after.another' : 'recipe.after.which')} hint={chosen.length ? undefined : goesTo()}>
            <Select label={t('recipe.after.which')} value="" onChange={(id) => void choose(id)} options={[{ value: '', label: t(chosen.length ? 'recipe.after.choose' : 'recipe.after.none') }, ...others.map((r) => ({ value: r.id, label: r.name }))]} /></Row>
        )}
      </Section>
      <Section title={t('recipe.title')} description={t('recipe.body')}>
        {loading && !list.length ? <div className="p-4"><Spinner /></div> : list.map((r) => (
          <Row key={r.id} label={r.name} hint={[`/${slashOf(r.name)}`, r.scope === 'folder' && !r.folderId ? t('recipe.folder.gone') : t(`recipe.scope.${r.scope}`), r.model && serviceAndModel(r.model, status, t), r.builtin ? '' : t('recipe.mine')].filter(Boolean).join(' · ')}>
            {slots('recipeRow').map((s) => <Boundary key={s.id}><s.component item={r} /></Boundary>)}
            {r.builtin && <Button size="sm" variant="ghost" icon={Copy} aria-label={t('recipe.copy.of', { name: r.name })} onClick={() => setOpen({ start: copyOf(r, list) })}>{t('common.copy')}</Button>}
            <Button size="sm" aria-label={`${t('common.edit')}: ${r.name}`} onClick={() => setOpen({ start: draftOf(r), was: r })}>{t('common.edit')}</Button>
            <Menu align="end" trigger={<button type="button" aria-label={t('recipe.more', { name: r.name })} className="inline-flex size-7 items-center justify-center rounded-lg text-ink-2 hover:bg-fill hover:text-ink"><MoreHorizontal size={16} aria-hidden /></button>} items={[
              { label: t('recipe.copy'), icon: Copy, run: () => setOpen({ start: copyOf(r, list) }) },
              { label: t('recipe.export'), icon: Download, run: () => void exportRecipes([r], slashOf(r.name)) }, '-',
              { label: t('common.delete'), icon: Trash2, danger: true, run: () => void removeRecipe(r) },
            ]} />
          </Row>
        ))}
        <div className="flex flex-wrap gap-2 p-3">
          <Button size="sm" icon={Plus} onClick={() => setOpen({ start: draftOf() })}>{t('recipe.new')}</Button>
          <Button size="sm" variant="ghost" icon={Upload} onClick={() => picker.current?.click()}>{t('recipe.import')}</Button>
          <input ref={picker} type="file" hidden accept=".json,application/json" aria-label={t('recipe.import')} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readRecipes(f).then(setFound); e.target.value = '' }} />
          {mine.length > 0 && <Button size="sm" variant="ghost" icon={Download} onClick={() => void exportRecipes(mine, t('recipe.file'))}>{t('recipe.export.mine')}</Button>}
          {missing > 0 && <Button size="sm" variant="ghost" icon={Undo2} onClick={() => { recipes.bringBack().catch(toastError) }}>{t('recipe.bringBack')}</Button>}
        </div>
      </Section>
      {slots('recipesBelow').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}
      {found && <IncomingRecipes found={found} onClose={() => setFound(null)} />}
      {open && <RecipeEditor start={open.start} was={open.was} onClose={() => setOpen(null)} />}
    </>
  )
}
