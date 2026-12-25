import { recipesContract, type RecipeInput } from '@shared/contracts/recipes'
import { slashOf } from '@shared/recipes'
import type { Recipe } from '@shared/types'
import { client, useEvent } from '../../../core/api'
import { t, useT } from '../../../core/i18n'
import { useQuery } from '../../../core/query'
import { useSetting } from '../../../core/settings'
import { confirm, toast, toastError } from '../../../ui'
import { serviceAndModel, useAiStatus } from '../../../ui/ModelPicker'

export const recipes = client(recipesContract)
export type Draft = Required<Omit<RecipeInput, 'id'>> & { id?: string }
export const draftOf = (r: Partial<Recipe> = {}): Draft => ({ ...(r.id ? { id: r.id } : {}), name: r.name ?? '', description: r.description ?? '', prompt: r.prompt ?? '', scope: r.scope ?? 'any', folderId: r.folderId ?? null, model: r.model ?? '' })

export function useRecipes(): { list: Recipe[]; missing: number; loading: boolean; reload: () => void } {
  const q = useQuery('recipes', () => recipes.list())
  useEvent(recipesContract, 'changed', q.reload)
  return { list: q.data?.recipes ?? [], missing: q.data?.missing ?? 0, loading: q.loading, reload: q.reload }
}
/** The recipes that run after each meeting, and the service that then gets the meetings: said before the first one goes there, not after. */
export function useAfter() {
  const { t } = useT()
  const { status } = useAiStatus()
  const [after, setAfter] = useSetting<string[]>('recipes.after')
  const goesTo = (model = ''): string => {
    const name = status?.fake ? t('chat.model.demo') : model ? serviceAndModel(model, status, t) : status?.smart && serviceAndModel(status.smart, status, t)
    return name ? t('recipe.after.goesTo', { name }) : t('recipe.after.noService')
  }
  const service = (model: string) => (model || status?.smart || '').split('/')[0]
  const ask = (name: string, model: string) => confirm({ title: t('recipe.after.ask', { name }), body: goesTo(model), confirm: t('recipe.after.turnOn') })
  /** whether a change to this recipe sends the meetings somewhere else */
  const moves = (was: Recipe | undefined, model: string): boolean => !!was && after.includes(was.id) && service(was.model) !== service(model)
  return { after, setAfter, goesTo, ask, moves }
}
/** What a copy starts as: the same under a name that is free. */
export function copyOf(r: Recipe, list: Pick<Recipe, 'name'>[]): Draft {
  const taken = new Set(list.map((x) => slashOf(x.name)))
  let n = 2
  while (taken.has(slashOf(`${r.name.slice(0, 55)} ${n}`))) n++
  return { ...draftOf({ ...r, id: '' }), name: `${r.name.slice(0, 55)} ${n}` }
}
export async function removeRecipe(r: Pick<Recipe, 'id' | 'name'>): Promise<void> {
  try {
    await recipes.remove({ id: r.id })
    toast(t('recipe.deleted', { name: r.name }), { ms: 10_000, action: { label: t('common.undo'), run: () => { recipes.restore({ id: r.id }).catch(toastError) } } })
  } catch (e) { toastError(e) }
}
/** The browser part of the window saves the file and asks the person where. */
export async function exportRecipes(list: Pick<Recipe, 'id'>[], name: string): Promise<void> {
  try {
    const url = URL.createObjectURL(new Blob([await recipes.export({ ids: list.map((r) => r.id) })], { type: 'application/json' }))
    Object.assign(document.createElement('a'), { href: url, download: `${name}.json` }).click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) { toastError(e) }
}
export type Incoming = Awaited<ReturnType<typeof recipes.read>>
/** What a file would add, or null when there is nothing for the person to read. */
export async function readRecipes(file: File): Promise<Incoming | null> {
  try {
    const found = await recipes.read({ text: await file.text() })
    if (found.recipes.length) return found
    toast(t('recipe.imported.same', { n: found.skipped }))
  } catch (e) { toastError((e as { code?: string }).code === 'invalid_input' ? Object.assign(new Error(), { code: 'recipe_file' }) : e) }
  return null
}
