import { boxesOf, changeBoxes } from '@shared/boxes'
import { fold } from '@shared/text'
import type { Doc } from '@shared/types'
import type { Line } from '../../material'

const DAY = 86_400_000
/** a deadline as the model is asked to write it: the words that were used, and the day they mean */
const DEADLINE = /\(([^()]*?)[\s,;:\u2013\u2014-]*(\d{4}-\d{2}-\d{2})\)/
/** languages whose names of days and months are looked for in what was said */
const NAMES = ['pt', 'en', 'es', 'fr', 'de', 'it']

/**
 * Takes the days out of the tasks a model wrote and gives them apart, by the place of the checkbox. A day counts only
 * when the line the task points to speaks of it: a model that makes one up leaves a task without a date.
 */
export function takeDates(doc: Doc, lines: Pick<Line, 'href' | 'text'>[], meeting: number): { doc: Doc; due: Map<number, number> } {
  const due = new Map<number, number>()
  if (!boxesOf(doc).some((b) => DEADLINE.test(b.text))) return { doc, due }
  return {
    due,
    doc: changeBoxes(doc, (box, at) => {
      const found = DEADLINE.exec(box.text)
      if (!found) return null
      const [all, words, date] = found as unknown as [string, string, string]
      // noon, so that the day stays the same a few time zones away
      const day = new Date(`${date}T12:00:00`).getTime()
      const said = fold(lines.filter((l) => box.sources.includes(l.href)).map((l) => l.text).join('\n'))
      if (Number.isFinite(day) && speaksOf(said, words, day, meeting)) due.set(at, day)
      return { text: box.text.replace(all, words.trim() ? `(${words.trim()})` : '').replace(/\s+/g, ' ').trim() }
    }),
  }
}

function speaksOf(said: string, words: string, day: number, meeting: number): boolean {
  const days = Math.round((day - new Date(meeting).setHours(12, 0, 0, 0)) / DAY)
  if (days < 0 || days > 730) return false
  const has = (text: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${fold(text).replace(/[^\p{L}\p{N}]+/gu, '[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'u').test(said)
  if (has(String(new Date(day).getDate())) || words.split(/[^\p{L}\p{N}]+/u).some((w) => (w.length > 3 || /^\d+$/.test(w)) && has(w))) return true
  return NAMES.some((lang) => {
    const near = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }), name = (o: Intl.DateTimeFormatOptions) => new Date(day).toLocaleDateString(lang, o)
    return has(name({ weekday: 'long' }).split('-')[0]!) || has(name({ month: 'long' })) || (days < 3 && has(near.format(days, 'day'))) || (days < 15 && has(near.format(1, 'week'))) || (days < 62 && has(near.format(1, 'month')))
  })
}
