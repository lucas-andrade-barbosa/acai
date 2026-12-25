import type { Settings } from './core/settings'

export type Lang = 'pt-BR' | 'en'
let system = Intl.DateTimeFormat().resolvedOptions().locale
/** Electron's locale is what the interface follows; Node's own can differ from it. */
export const setSystemLocale = (locale: string): void => { system = locale }
/** The language the interface is in, for text that main writes. */
export function appLanguage(settings: Pick<Settings, 'all'>): Lang {
  const set = settings.all()['app.language']
  return set === 'pt-BR' || set === 'en' ? set : system.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
}
