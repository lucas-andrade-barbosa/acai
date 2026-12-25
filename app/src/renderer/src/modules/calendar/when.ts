/** The day of an event as the person reads it: today, tomorrow or the date. */
export function dayLabel(at: number, lang: string, t: (key: string) => string, now = Date.now()): string {
  const start = (d: number) => new Date(d).setHours(0, 0, 0, 0)
  const days = Math.round((start(at) - start(now)) / 86_400_000)
  if (days === 0) return t('calendar.today')
  if (days === 1) return t('calendar.tomorrow')
  return new Date(at).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' })
}

/** From when to when, written out in the app's language: the date fields follow the system's order of day and month. */
export const whenText = (from: number, to: number, lang: string): string =>
  new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).formatRange(from, to)

/** The value of a date-and-time field, in this computer's time. */
export const fieldValue = (at: number): string => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

/** The moment a field's value stands for when the clock skips it (summer time starting), or null for a time that exists. */
export function skippedTo(value: string): number | null {
  const at = new Date(value).getTime()
  return Number.isFinite(at) && fieldValue(at) !== value.slice(0, 16) ? at : null
}
