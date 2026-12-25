import type { Lang } from '../../core/i18n'

const midnight = (at: number | Date): number => new Date(at).setHours(0, 0, 0, 0)
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** "Hoje", "Ontem", "Quinta-feira, 17 de dezembro", and the year when it is not this one. */
export function dayLabel(at: number, lang: Lang, now = Date.now()): string {
  // rounding absorbs the hour that days gain or lose when clocks change
  const ago = Math.round((midnight(now) - midnight(at)) / 86_400_000)
  if (ago === 0 || ago === 1) return upper(new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-ago, 'day'))
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return upper(new Date(at).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) }))
}
export function byDay<T extends { createdAt: number }>(rows: T[]): { day: number; rows: T[] }[] {
  const out: { day: number; rows: T[] }[] = []
  for (const r of rows) {
    const day = midnight(r.createdAt)
    const last = out.at(-1)
    if (last?.day === day) last.rows.push(r); else out.push({ day, rows: [r] })
  }
  return out
}
