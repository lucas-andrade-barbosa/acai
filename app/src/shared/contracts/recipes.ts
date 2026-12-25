import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import { visible } from '../recipes'
import type { Id, Recipe } from '../types'

const id = z.object({ id: z.string() })
/** what nobody could see in the editor is left out, wherever the text came from */
const seen = z.string().transform(visible)
const words = { name: seen.pipe(z.string().trim().min(1).max(60)), description: seen.pipe(z.string().trim().max(200)).default(''), prompt: seen.pipe(z.string().trim().min(1).max(8000)), scope: z.enum(['any', 'note', 'folder', 'library']).default('any') }

/** a recipe as it goes from one person to another */
const shared = z.object(words)
export type SharedRecipe = z.output<typeof shared>

export const recipeInput = z.object({ id: z.string().optional(), ...words, folderId: z.string().nullable().default(null), /** `<provider>/<model>`; empty: the one chosen for the conversation */ model: z.string().max(300).default('') })
export type RecipeInput = z.input<typeof recipeInput>

/** A file of recipes. It names no folder and no model: which service gets the text is for the person who opens it to choose. */
export const recipeFile = z.object({ format: z.literal('acai-recipes'), version: z.literal(1), recipes: z.array(shared).min(1).max(200) })
export const MAX_RECIPE_FILE = 2_000_000

/** how many recipes may run after each meeting */
export const MOST_AFTER = 5

export const recipesContract = defineContract('recipes', {
  /** `missing`: how many of the ready-made ones were deleted */
  list: method(noInput).returns<{ recipes: Recipe[]; missing: number }>(),
  save: method(recipeInput).returns<Recipe>(),
  remove: method(id).returns<void>(),
  /** undoes `remove`, until the app closes */
  restore: method(id).returns<void>(),
  /** puts a ready-made recipe back to how it came */
  reset: method(id).returns<void>(),
  bringBack: method(noInput).returns<void>(),
  export: method(z.object({ ids: z.array(z.string()).min(1).max(200) })).returns<string>(),
  /** what a file would add, for the person to read; nothing is kept yet */
  read: method(z.object({ text: z.string().max(MAX_RECIPE_FILE) })).returns<{ recipes: SharedRecipe[]; /** how many are here already */ skipped: number; /** how many had characters nobody can see, which were taken out */ cleaned: number }>(),
  /** adds the recipes the person read and accepted, exactly as they were shown */
  add: method(z.object({ recipes: z.array(shared).min(1).max(200) })).returns<{ added: number }>(),
}, {} as {
  changed: null
  /** the recipe that runs by itself after a meeting has answered, or could not */
  ran: { noteId: Id; threadId: Id | null; name: string; error: string | null }
})
