/** The language of the parts main draws itself: tray, menus, notifications, dialogs. Follows `app.language`. */
export type MainLang = 'pt-BR' | 'en'
export const mainLang = (setting: unknown, locale: string): MainLang =>
  setting === 'pt-BR' || setting === 'en' ? setting : locale.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en'
