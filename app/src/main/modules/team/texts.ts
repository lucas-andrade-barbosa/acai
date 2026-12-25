import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { OfferKind, RecipeText, TemplateText } from '@shared/contracts/team'
import { slashOf, visible } from '@shared/recipes'
import type { Lang } from '../../language'

/** What the server may answer. The words come from other people: they are checked, and cleaned of what nobody can see, before anything uses them. */
const text = (max: number) => z.string().max(max)
/** empty is the language of the meeting; the names of languages come from their codes, and one without a name is left as usual */
const language = z.string().max(20).refine((code) => { try { return !code || !!Intl.getCanonicalLocales(code).length } catch { return false } })
const template = z.object({
  context: text(4000), sections: z.array(z.object({ title: text(120), instructions: text(2000) })).max(20),
  // a choice that only a newer app knows is left as usual
  style: z.object({ length: z.enum(['short', 'full']).optional().catch(undefined), shape: z.literal('text').optional().catch(undefined), tone: z.enum(['formal', 'plain']).optional().catch(undefined), language: language.optional().catch(undefined) }),
})
const recipe = z.object({ description: text(200), prompt: text(8000), scope: z.enum(['any', 'note', 'folder', 'library']) })
const offer = z.object({
  id: text(128), workspaceId: text(128), kind: z.enum(['template', 'recipe']), name: text(80).transform((s) => visible(s).trim()), owner: text(500).transform(visible),
  audience: z.enum(['workspace', 'groups']), version: z.number().int(), revision: z.number().int(), createdAt: z.number(), updatedAt: z.number(),
  mine: z.boolean(), removable: z.boolean(), itemId: text(128).optional(), groups: z.array(text(64)).optional(), mark: text(100).optional(),
})
/** An offer of a kind that only a newer app knows is left out, and the others still show. */
export const offers = z.array(z.unknown()).transform((all) => all.flatMap((o) => { const r = offer.safeParse(o); return r.success ? [r.data] : [] }))
export const saved = offer
const ownerEmail = text(500).transform(visible)
export const offered = z.discriminatedUnion('kind', [offer.extend({ kind: z.literal('template'), ownerEmail, text: template }), offer.extend({ kind: z.literal('recipe'), ownerEmail, text: recipe })])
export const groups = z.array(z.object({ id: text(64), name: text(200).transform(visible), people: z.array(text(128)) }))

export type Words = { name: string; text: TemplateText | RecipeText }

const UNTITLED = { 'pt-BR': 'Sem título', en: 'Untitled' }
/** The name, or one that says there is none: a server may let through one that nobody sees, or a recipe's that cannot be called in the chat. */
export const nameOf = (kind: OfferKind, name: string, lang: Lang): string => ((kind === 'recipe' ? slashOf(name) : name) ? name : UNTITLED[lang])

/** The same words with only what a person can see in them. Null when nothing is left to keep. */
export function seen(kind: OfferKind, { name, text: words }: Words, lang: Lang): Words | null {
  const clean = nameOf(kind, visible(name).trim(), lang)
  if (kind === 'recipe') {
    const { description, prompt, scope } = words as RecipeText, asks = visible(prompt).trim()
    return asks ? { name: clean, text: { description: visible(description).trim(), prompt: asks, scope } } : null
  }
  const { context, sections, style } = words as TemplateText
  return { name: clean, text: { context: visible(context), sections: sections.map((s) => ({ title: visible(s.title).trim(), instructions: visible(s.instructions) })).filter((s) => s.title), style } }
}

/** The same mark means the same words. */
export function markOf(kind: OfferKind, { name, text: words }: Words): string {
  const parts = kind === 'recipe' ? (({ description, prompt, scope }: RecipeText) => [description, prompt, scope])(words as RecipeText)
    : (({ context, sections, style }: TemplateText) => [context, sections.map((s) => [s.title, s.instructions]), style.length ?? null, style.shape ?? null, style.tone ?? null, style.language ?? null])(words as TemplateText)
  return createHash('sha256').update(JSON.stringify([name, parts])).digest('hex')
}
