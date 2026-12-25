export const PERIODS = ['any', 'today', 'week', 'month', 'year', 'custom'] as const
export type Period = (typeof PERIODS)[number]

const parse = (day: string | null): Date | null => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day ?? ''); return m ? new Date(+m[1]!, +m[2]! - 1, +m[3]!) : null }
/** The moments a period starts and ends, in the person's own time zone. Days given as `2026-12-31` include the whole day. */
export function periodRange(period: Period, from: string | null, to: string | null, now = new Date()): { from?: number; to?: number } {
  const back = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime()
  switch (period) {
    case 'today': return { from: back(0) }
    case 'week': return { from: back(6) }
    case 'month': return { from: back(29) }
    case 'year': return { from: new Date(now.getFullYear(), 0, 1).getTime() }
    case 'custom': {
      const a = parse(from), b = parse(to)
      return { ...(a ? { from: a.getTime() } : {}), ...(b ? { to: new Date(b.getFullYear(), b.getMonth(), b.getDate() + 1).getTime() - 1 } : {}) }
    }
    default: return {}
  }
}
