import { useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import { notesContract } from '@shared/contracts/notes'
import { fieldsOf, slashOf, visible } from '@shared/recipes'
import type { Recipe, RecipeScope } from '@shared/types'
import { client } from '../../../core/api'
import { useT } from '../../../core/i18n'
import { useQuery } from '../../../core/query'
import { Button, confirm, Dialog, Field, Input, Select, Textarea, toast, toastError } from '../../../ui'
import { ModelPicker } from '../../../ui/ModelPicker'
import { recipes, removeRecipe, useAfter, type Draft } from './live'

const notes = client(notesContract)
const SCOPES: RecipeScope[] = ['any', 'note', 'folder', 'library']

/** Writes or changes a recipe. `was` is the recipe as it is stored, when there is one. */
export function RecipeEditor({ start, was, onClose }: { start: Draft; was?: Recipe | undefined; onClose: () => void }) {
  const { t } = useT()
  const [d, setDraft] = useState(start)
  const set = (patch: Partial<Draft>) => setDraft((now) => ({ ...now, ...patch }))
  const folders = useQuery(d.scope === 'folder' ? 'recipe:folders' : null, () => notes.folders()).data
  const asks = fieldsOf(d.prompt).map((f) => f.name)
  const slash = slashOf(d.name)
  const { goesTo, ask, moves } = useAfter()
  const save = async () => {
    if (moves(was, d.model) && !await ask(d.name, d.model)) return
    const unseen = [d.name, d.description, d.prompt].some((s) => visible(s) !== s)
    try { const r = await recipes.save(d); toast([t('recipe.saved', { slash: slashOf(r.name) }), unseen ? t('recipe.cleaned') : ''].filter(Boolean).join(' ')); onClose() } catch (e) { toastError(e) }
  }
  const reset = async () => {
    if (!await confirm({ title: t('recipe.reset.ask', { name: d.name }), body: [t('recipe.reset.body'), moves(was, '') ? goesTo() : ''].filter(Boolean).join(' '), confirm: t('recipe.reset'), danger: true })) return
    try { await recipes.reset({ id: d.id! }); onClose() } catch (e) { toastError(e) }
  }
  return (
    <Dialog open width={600} onClose={onClose} title={t(d.id ? 'recipe.edit' : 'recipe.new')} footer={<>
      {was && <Button variant="danger" className="mr-auto" icon={Trash2} onClick={() => { void removeRecipe(was); onClose() }}>{t('common.delete')}</Button>}
      {was?.starter && !was.builtin && <Button variant="ghost" icon={RotateCcw} onClick={() => void reset()}>{t('recipe.reset')}</Button>}
      <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button variant="primary" disabled={!slash || !d.prompt.trim() || (d.scope === 'folder' && !d.folderId)} onClick={() => void save()}>{t('common.save')}</Button></>}>
      <div className="space-y-4">
        <Field label={t('recipe.name')} hint={slash ? t('recipe.name.hint', { slash }) : t('recipe.name.empty')}><Input autoFocus maxLength={60} value={d.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label={t('recipe.description')}><Input maxLength={200} value={d.description} onChange={(e) => set({ description: e.target.value })} /></Field>
        <Field label={t('recipe.prompt')} hint={asks.length ? t('recipe.prompt.asks', { names: asks.join(', ') }) : t('recipe.prompt.hint', { open: '{{', close: '}}' })}><Textarea maxLength={8000} className="min-h-36" value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} /></Field>
        <div className="flex flex-wrap items-start gap-4">
          <div className="space-y-1.5"><p className="text-[12px] font-medium text-ink-2">{t('recipe.scope')}</p>
            <div className="flex flex-wrap gap-2"><Select label={t('recipe.scope')} value={d.scope} onChange={(scope) => set({ scope })} options={SCOPES.map((s) => ({ value: s, label: t(`recipe.scope.${s}`) }))} />
              {d.scope === 'folder' && folders && (folders.length ? <Select label={t('recipe.folder')} value={folders.some((f) => f.id === d.folderId) ? d.folderId! : ''} onChange={(folderId) => set({ folderId: folderId || null })} options={[{ value: '', label: t('recipe.folder.choose') }, ...folders.map((f) => ({ value: f.id, label: f.name }))]} /> : <p className="self-center text-[12px] text-ink-2">{t('recipe.folder.none')}</p>)}</div></div>
          <div className="space-y-1.5"><p className="text-[12px] font-medium text-ink-2">{t('chat.model')}</p><ModelPicker compact label={t('chat.model')} auto={t('recipe.model.auto')} value={d.model} onChange={(model) => set({ model })} /></div>
        </div>
      </div>
    </Dialog>
  )
}
