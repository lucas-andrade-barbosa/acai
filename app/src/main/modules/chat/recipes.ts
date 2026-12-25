import { AppError } from '@shared/contract'
import { recipeFile, type RecipeInput, type SharedRecipe } from '@shared/contracts/recipes'
import type { RecipeText } from '@shared/contracts/team'
import { slashOf, visible } from '@shared/recipes'
import type { Id, Recipe, RecipeScope } from '@shared/types'
import { newId, type Db } from '../../core/db'
import type { Lang } from '../../language'
import type { HandedTexts } from '../../services'
import { STARTERS } from './starters'

interface Row { id: string; name: string; description: string; prompt: string; scope: RecipeScope; folder_id: string | null; model: string; builtin: number }
const isStarter = (id: Id): boolean => STARTERS.some((s) => s.id === id)
const toRecipe = (r: Row): Recipe => ({ id: r.id, name: r.name, description: r.description, prompt: r.prompt, scope: r.scope, folderId: r.folder_id, model: r.model, builtin: !!r.builtin, starter: isStarter(r.id) })
const LIVE = 'deleted_at IS NULL'
/** The name, or the name with a number when another recipe answers to it. */
function numbered(wanted: string, taken: Set<string>): string {
  let name = wanted
  for (let n = 2; taken.has(slashOf(name)); n++) name = `${wanted.slice(0, 55)} ${n}`
  return name
}

/** Saved prompts. They follow the templates of `enhance`: a ready-made one becomes the person's when edited, and can be put back. */
export class Recipes {
  constructor(private db: Db, private changed: () => void) {}

  /** Writes the ready-made ones in the app's language, leaving alone those the person edited or deleted. */
  seed(lang: Lang): void {
    this.db.tx(() => {
      // the person's names stay: a ready-made one that would answer to the same gets a number
      const taken = new Set(this.list().filter((r) => !r.builtin).map((r) => slashOf(r.name)))
      for (const s of STARTERS) {
        const name = numbered(s.name[lang], taken)
        taken.add(slashOf(name))
        this.db.run(`INSERT INTO recipes (id, name, description, prompt, scope, builtin) VALUES (:id, :name, :description, :prompt, :scope, 1)
          ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, prompt = excluded.prompt, scope = excluded.scope, folder_id = NULL, model = '' WHERE builtin = 1`,
        { id: s.id, name, description: s.description[lang], prompt: s.prompt[lang], scope: s.scope })
      }
    })
    this.changed()
  }
  /** Run at start: what was deleted can no longer be undone. A ready-made one stays marked, or it would come back. */
  purge(): void { for (const { id } of this.db.all<{ id: string }>('SELECT id FROM recipes WHERE deleted_at IS NOT NULL')) if (!isStarter(id)) this.db.run('DELETE FROM recipes WHERE id = :id', { id }) }

  /** The person's own first, so theirs wins when a ready-made one has the same name. */
  list(): Recipe[] { return this.db.all<Row>(`SELECT * FROM recipes WHERE ${LIVE} ORDER BY builtin, name COLLATE NOCASE`).map(toRecipe) }
  missing(): number { return STARTERS.length - this.list().filter((r) => r.starter).length }
  get(id: Id): Recipe | null { const r = this.db.get<Row>(`SELECT * FROM recipes WHERE id = :id AND ${LIVE}`, { id }); return r ? toRecipe(r) : null }

  save(input: RecipeInput): Recipe {
    const old = input.id ? this.get(input.id) : null
    if (input.id && !old) throw new AppError('recipe_not_found', 'This recipe no longer exists.')
    const slash = slashOf(input.name)
    if (!slash) throw new AppError('recipe_name', 'The name needs a letter or a number.')
    if (this.taken(old?.id).has(slash)) throw new AppError('recipe_name_taken', 'Another recipe has this name.')
    const id = old?.id ?? newId()
    const next = { name: input.name, description: input.description ?? '', prompt: input.prompt, scope: input.scope ?? 'any', folderId: input.scope === 'folder' ? input.folderId ?? null : null, model: input.model ?? '' }
    const same = !!old?.builtin && (Object.keys(next) as (keyof typeof next)[]).every((k) => next[k] === old[k])
    this.db.run(`INSERT INTO recipes (id, name, description, prompt, scope, folder_id, model) VALUES (:id, :name, :description, :prompt, :scope, :folderId, :model)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, prompt = excluded.prompt, scope = excluded.scope, folder_id = excluded.folder_id, model = excluded.model, builtin = :same`, { id, ...next, same })
    this.changed()
    return this.get(id)!
  }
  remove(id: Id): void { this.db.run('UPDATE recipes SET deleted_at = :now WHERE id = :id', { id, now: Date.now() }); this.changed() }
  /** Under another name when its own was taken meanwhile. */
  restore(...ids: Id[]): void {
    this.db.tx(() => {
      for (const id of ids) {
        const name = this.db.get<{ name: string }>('SELECT name FROM recipes WHERE id = :id AND deleted_at IS NOT NULL', { id })?.name
        if (name === undefined) continue
        this.db.run('UPDATE recipes SET deleted_at = NULL, name = :name WHERE id = :id', { id, name: numbered(name, this.taken()) })
      }
    })
    this.changed()
  }
  reset(id: Id, lang: Lang): void { if (isStarter(id)) this.db.run('UPDATE recipes SET builtin = 1 WHERE id = :id', { id }); this.seed(lang) }
  bringBack(): void { this.restore(...STARTERS.map((s) => s.id)) }

  /** The recipes as they go from one person to another: like a file, without a folder or a model. */
  handed(runs: (id: Id) => boolean): HandedTexts<RecipeText> {
    return {
      read: (id) => { const r = this.get(id); return r && !r.builtin ? { name: r.name, text: { description: r.description, prompt: r.prompt, scope: r.scope } } : null },
      add: (name, text) => this.save({ ...text, name: numbered(name, this.taken()) }).id,
      put: (id, name, text) => { const old = this.get(id); this.save({ ...text, id, name: numbered(name, this.taken(id)), folderId: old?.folderId ?? null, model: old?.model ?? '' }) },
      runs,
    }
  }
  export(ids: Id[]): string {
    const recipes = this.list().filter((r) => ids.includes(r.id)).map(({ name, description, prompt, scope }) => ({ name, description, prompt, scope }))
    return `${JSON.stringify({ format: 'acai-recipes', version: 1, recipes }, null, 2)}\n`
  }
  /** What a file would add, for the person to read before any of it is kept: the same recipe is skipped, another with a name in use gets a number. */
  read(text: string): { recipes: SharedRecipe[]; skipped: number; cleaned: number } {
    let json: unknown
    try { json = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { /* said below */ }
    const file = recipeFile.safeParse(json)
    if (!file.success) throw new AppError('recipe_file', 'This is not a file of recipes.')
    const recipes = this.fresh(file.data.recipes)
    const cleaned = (json as { recipes: Record<string, unknown>[] }).recipes.filter((r) => ['name', 'description', 'prompt'].some((k) => typeof r[k] === 'string' && visible(r[k]) !== r[k])).length
    return { recipes, skipped: file.data.recipes.length - recipes.length, cleaned }
  }
  /** Adds recipes the person accepted, and changes nothing that is here. */
  add(recipes: SharedRecipe[]): { added: number } {
    const fresh = this.fresh(recipes)
    this.db.tx(() => { for (const r of fresh) this.save(r) })
    return { added: fresh.length }
  }
  private fresh(recipes: SharedRecipe[]): SharedRecipe[] {
    const known = this.list().map(({ prompt, scope }) => ({ prompt, scope })), taken = this.taken(), out: SharedRecipe[] = []
    for (const r of recipes) {
      if (!slashOf(r.name)) throw new AppError('recipe_name', 'The name needs a letter or a number.')
      if (known.some((x) => x.prompt === r.prompt && x.scope === r.scope)) continue
      const name = numbered(r.name, taken)
      taken.add(slashOf(name)); known.push(r); out.push({ ...r, name })
    }
    return out
  }
  private taken(but?: Id): Set<string> { return new Set(this.list().filter((r) => r.id !== but).map((r) => slashOf(r.name))) }
}
