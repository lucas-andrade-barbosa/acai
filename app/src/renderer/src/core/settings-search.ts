import { shownTexts, translate, type Lang } from './i18n'
import { modules, settingsPages } from './registry'
import type { SettingsPage } from './module'

const wordsOf = (text: string): string[] => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Portuguese and English plurals, after the accents are gone. Short words are left as they are. */
const singular = (w: string): string => w.length <= 3 ? w : w
  .replace(/(oes|aes)$/, 'ao').replace(/ais$/, 'al').replace(/eis$/, 'el').replace(/ies$/, 'y')
  .replace(/(r|z|x|ss|ch|sh)es$/, '$1').replace(/([^s])s$/, '$1')

/** -ns is the plural of -m in Portuguese (som, sons) and of -n in English: both are tried. */
const singulars = (w: string): string[] => (w.length > 3 && w.endsWith('ns') ? [singular(w), `${w.slice(0, -2)}m`] : [singular(w)])

/** `typed` starts `word`, in the singular or the plural. */
const starts = (word: string, typed: string): boolean => word.startsWith(typed) || singulars(typed).some((t) => singulars(word).some((w) => w.startsWith(t)))

/**
 * The settings pages for what was typed, every word of it found at the start of a word: in the page's name first, then
 * in its keywords, then in what the page says, the page that says it most ahead.
 */
export function searchSettings(query: string, lang: Lang): SettingsPage[] {
  const typed = wordsOf(query)
  if (!typed.length) return query.trim() ? [] : settingsPages
  const found = settingsPages.flatMap((page) => {
    // a feature with several pages says which of its words are on which
    const text = shownTexts(modules.find((m) => m.settings?.includes(page))?.strings?.[lang] ?? {})
      .filter(([key]) => !page.search || page.search.some((start) => key.startsWith(start))).map(([, value]) => wordsOf(value))
    const name = wordsOf(translate(lang, page.label))
    const short = [...name, ...wordsOf(page.keywords ?? '')]
    const has = (words: string[], t: string): boolean => words.some((w) => starts(w, t))
    if (!typed.every((t) => has(short, t) || text.some((words) => has(words, t)))) return []
    const tier = typed.every((t) => has(name, t)) ? 0 : typed.every((t) => has(short, t)) ? 1 : 2
    return [{ page, tier, times: text.filter((words) => typed.some((t) => has(words, t))).length }]
  })
  return found.sort((a, b) => a.tier - b.tier || (a.tier === 2 ? b.times - a.times : 0)).map((f) => f.page)
}
