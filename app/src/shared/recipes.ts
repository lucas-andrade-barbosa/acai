import type { ChatScope, Recipe } from './types'

/** Characters that take no room or change the order of others: a model reads them and a person does not see them. */
const UNSEEN = /[\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFE00-\uFE0F\uFFA0\u{E0000}-\u{E0FFF}]|(?![\t\n\r])\p{Cc}/gu
/** the only two that a visible sign needs: those that make an emoji of several */
const EMOJI = /(?<=[\p{Extended_Pictographic}0-9#*])\uFE0F|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})/uy
/** The text as a person sees it. */
export const visible = (s: string): string => s.replace(UNSEEN, (c, at: number) => { EMOJI.lastIndex = at; return EMOJI.test(s) ? c : '' })

/** many blank lines, or a very long run of spaces, after which the rest of a text is easily missed */
const GAP = /\n((?:[^\S\n]*\n){4,})|[^\S\n]{100,}/g
/** A text to be read before it is trusted: what stands between its long gaps, and how big each gap was. */
export function withoutGaps(text: string): (string | { lines: number } | { spaces: number })[] {
  const out: ReturnType<typeof withoutGaps> = []
  let from = 0
  for (const m of text.matchAll(GAP)) {
    out.push(text.slice(from, m.index), m[1] ? { lines: m[1].split('\n').length - 1 } : { spaces: m[0].length })
    from = m.index + m[0].length
  }
  return [...out, text.slice(from)].filter((x) => x !== '')
}

/** `{{client}}` asks for a value when the recipe runs; `{{tone=friendly}}` also suggests one. */
const FIELD = /\{\{([^{}=\n]+)(?:=([^{}\n]*))?\}\}/g
export interface RecipeField { name: string; usual: string }

export function fieldsOf(prompt: string): RecipeField[] {
  const found = new Map<string, RecipeField>()
  for (const [, raw, usual = ''] of prompt.matchAll(FIELD)) {
    const name = raw!.trim(), had = found.get(name.toLowerCase())
    if (name && !had?.usual) found.set(name.toLowerCase(), { name: had?.name ?? name, usual: usual.trim() })
  }
  return [...found.values()]
}
/** Puts the values in, in one pass, so a value that looks like a field stays as it was typed. */
export function fillIn(prompt: string, values: Record<string, string> = {}): string {
  const all = new Map(fieldsOf(prompt).map((f) => [f.name.toLowerCase(), values[f.name]?.trim() || f.usual]))
  return prompt.replace(FIELD, (as, raw: string) => all.get(raw.trim().toLowerCase()) ?? as)
}

/** What is typed after `/`: "Resumo rápido" is `resumo-rapido`. */
export const slashOf = (name: string): string => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')

/** Whether a recipe can run in a conversation about `scope`. One tied to a folder takes the conversation there. */
export function fits(r: Pick<Recipe, 'scope' | 'folderId'>, scope: ChatScope): boolean {
  if (r.scope === 'any') return true
  return r.scope === 'note' ? scope.kind === 'note' : scope.kind !== 'note' && (r.scope === 'library' || !!r.folderId)
}
/** Can run with nobody there to fill it in, on the note of a meeting that just ended. */
export const runsAlone = (r: Recipe): boolean => (r.scope === 'any' || r.scope === 'note') && fieldsOf(r.prompt).every((f) => f.usual)

/** A recipe ready to be asked: the whole request, what the conversation shows of it, and where it goes. */
export interface Run { text: string; /** the part the person wrote just now, not the recipe */ typed: string; shown: string; model: string; scope: ChatScope | null }
export function runOf(r: Recipe, values: Record<string, string>, extra: string): Run {
  const filled = fieldsOf(r.prompt).map((f) => ({ ...f, value: values[f.name]?.trim() || f.usual }))
  return {
    text: [fillIn(r.prompt, values), extra].filter(Boolean).join('\n\n'),
    typed: [...filled.filter((f) => f.value !== f.usual).map((f) => f.value), extra].filter(Boolean).join('\n'),
    shown: [r.name, ...filled.map((f) => `${f.name}: ${f.value}`), extra].filter(Boolean).join('\n').slice(0, 500),
    model: r.model, scope: r.scope === 'folder' && r.folderId ? { kind: 'folder', folderId: r.folderId } : null,
  }
}
/** The recipe a question starts with, and what was typed after it. The name may be written with spaces; the longest one wins. */
export function called(list: Recipe[], text: string, scope: ChatScope): { recipe: Recipe; extra: string } | null {
  if (!/^\/\S/.test(text)) return null
  for (const end of [...text.matchAll(/\S+/g)].slice(0, 30).map((m) => m.index + m[0].length).reverse()) {
    const name = slashOf(text.slice(1, end)), recipe = name && list.find((r) => slashOf(r.name) === name && fits(r, scope))
    if (recipe) return { recipe, extra: text.slice(end).trim() }
  }
  return null
}
/** What Tab writes in place of `text`: the whole name of the recipe, ready for more words. Null when it is there already, or cannot run here. */
export function completed(text: string, r: Recipe | undefined, scope: ChatScope): string | null {
  const whole = r && fits(r, scope) ? `/${slashOf(r.name)} ` : null
  return whole === text ? null : whole
}
/** Recipes whose name goes with what was typed after the slash; those that can run here come first, and of them the one with exactly this name. */
export function matching(list: Recipe[], typed: string, scope: ChatScope): Recipe[] {
  const q = slashOf(typed)
  const rank = (r: Recipe) => (fits(r, scope) ? 0 : 3) + (slashOf(r.name) === q ? 0 : slashOf(r.name).startsWith(q) ? 1 : 2)
  return list.filter((r) => slashOf(r.name).includes(q)).sort((a, b) => rank(a) - rank(b))
}
