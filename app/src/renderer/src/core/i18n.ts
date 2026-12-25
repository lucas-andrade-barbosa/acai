import { useSetting, getSetting } from './settings'

export type Lang = 'pt-BR' | 'en'
export type Dict = Record<string, string>
const dicts: Record<Lang, Dict> = { 'pt-BR': {}, en: {} }
let systemLocale = 'pt-BR'
export const setSystemLocale = (l: string): void => { systemLocale = l }

export function addStrings(strings: Record<Lang, Dict>): void { for (const l of ['pt-BR', 'en'] as const) Object.assign(dicts[l], strings[l]) }
const pick = (setting: string | undefined): Lang => (setting === 'pt-BR' || setting === 'en' ? setting : systemLocale.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en')
export const currentLang = (): Lang => pick(getSetting<string>('app.language'))

type Vars = Record<string, string | number>
/** `{name}` is replaced; `{n|nota|notas}` picks singular or plural by the value of `n`. */
export function translate(lang: Lang, key: string, vars: Vars = {}): string {
  const text = dicts[lang][key] ?? dicts.en[key] ?? key
  return text.replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (_m, name: string, one?: string, many?: string) =>
    one === undefined ? String(vars[name] ?? '') : Number(vars[name]) === 1 ? one : many!)
}
export const t = (key: string, vars?: Vars): string => translate(currentLang(), key, vars)
export function useT(): { t: (key: string, vars?: Vars) => string; lang: Lang } {
  const [setting] = useSetting<string>('app.language')
  const lang = pick(setting)
  return { t: (key, vars) => translate(lang, key, vars), lang }
}
export const dictionaries = dicts
