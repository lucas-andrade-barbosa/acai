import { isMac, keyLabel } from './platform'
import { useSetting, getSetting } from './settings'
import { linuxStrings } from './strings-linux'

export type Lang = 'pt-BR' | 'en'
export type Dict = Record<string, string>
const dicts: Record<Lang, Dict> = { 'pt-BR': {}, en: {} }
let systemLocale = 'pt-BR'
/** what reads differently on Linux takes the place of the text every system has */
const own: Record<Lang, Dict> | null = typeof window !== 'undefined' && window.acai?.platform === 'linux' ? linuxStrings : null
export const setSystemLocale = (l: string): void => { systemLocale = l }

export function addStrings(strings: Record<Lang, Dict>): void { for (const l of ['pt-BR', 'en'] as const) Object.assign(dicts[l], strings[l]) }
const pick = (setting: string | undefined): Lang => (setting === 'pt-BR' || setting === 'en' ? setting : systemLocale.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en')
export const currentLang = (): Lang => pick(getSetting<string>('app.language'))

/** A text whose key ends like this takes the place of the one without it on a Mac. */
const ON_MAC = '.onMac'
const textOf = (dict: Dict, key: string): string | undefined => (isMac() ? dict[key + ON_MAC] : undefined) ?? dict[key]
/** The texts of `dict` that this system shows, each once. */
export const shownTexts = (dict: Dict): [key: string, text: string][] => Object.keys(dict).filter((key) => !key.endsWith(ON_MAC)).map((key) => [key, withKeys(textOf(dict, key)!)])
/** `{keys:Ctrl+V}` is shown with this system's names of the keys. */
const withKeys = (text: string): string => text.replace(/\{keys:([^}]+)\}/g, (_m, keys: string) => keyLabel(keys))

type Vars = Record<string, string | number>
/** `{name}` is replaced; `{n|nota|notas}` picks singular or plural by the value of `n`. */
export function translate(lang: Lang, key: string, vars: Vars = {}): string {
  const text = own?.[lang][key] ?? textOf(dicts[lang], key) ?? textOf(dicts.en, key) ?? key
  return withKeys(text).replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (_m, name: string, one?: string, many?: string) =>
    one === undefined ? String(vars[name] ?? '') : Number(vars[name]) === 1 ? one : many!)
}
export const t = (key: string, vars?: Vars): string => translate(currentLang(), key, vars)
export function useT(): { t: (key: string, vars?: Vars) => string; lang: Lang } {
  const [setting] = useSetting<string>('app.language')
  const lang = pick(setting)
  return { t: (key, vars) => translate(lang, key, vars), lang }
}
export const dictionaries = dicts
