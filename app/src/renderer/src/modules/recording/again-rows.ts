import type { Segment } from '@shared/types'

export interface AgainRow { startMs: number; before: Segment[]; after: Segment[]; same: boolean }
const words = (lines: Segment[]): string => lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim()
const who = (lines: Segment[]): string => [...new Set(lines.map((l) => `${l.source === 'mic'}|${l.speaker ?? ''}`))].join()

/** Puts what was said at the same time side by side. A row ends where nobody on either side is in the middle of a line. */
export function againRows(before: Segment[], after: Segment[]): AgainRow[] {
  const out: (AgainRow & { endMs: number })[] = []
  const all = [...before.map((line) => ({ line, to: 'before' as const })), ...after.map((line) => ({ line, to: 'after' as const }))].sort((a, b) => a.line.startMs - b.line.startMs)
  for (const { line, to } of all) {
    let row = out.at(-1)
    // the two never agree to the millisecond, so a little in common is not the same moment
    const common = row ? row.endMs - line.startMs : 0
    if (!row || common <= Math.min(500, (line.endMs - line.startMs) / 2)) { row = { startMs: line.startMs, endMs: line.endMs, before: [], after: [], same: false }; out.push(row) }
    row[to].push(line)
    row.endMs = Math.max(row.endMs, line.endMs)
  }
  return out.map(({ startMs, before: b, after: a }) => ({ startMs, before: b, after: a, same: words(b) === words(a) && who(b) === who(a) }))
}
