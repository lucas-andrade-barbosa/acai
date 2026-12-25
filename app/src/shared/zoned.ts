/** Clock time in a named zone. */
const formats = new Map<string, Intl.DateTimeFormat | null>()
/** Building a formatter is slow, so each zone has one. Null for a name that is not a zone. */
export function formatFor(timeZone: string): Intl.DateTimeFormat | null {
  let format = formats.get(timeZone)
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    } catch { format = null }
    formats.set(timeZone, format)
  }
  return format
}

/** What the zone's clock shows at a moment, written as if it were UTC. */
export function wallClock(at: number, timeZone: string): Date {
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0
  for (const p of formatFor(timeZone)!.formatToParts(at)) {
    if (p.type === 'year') year = +p.value
    else if (p.type === 'month') month = +p.value
    else if (p.type === 'day') day = +p.value
    else if (p.type === 'hour') hour = +p.value
    else if (p.type === 'minute') minute = +p.value
    else if (p.type === 'second') second = +p.value
  }
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second))
}

/** The time, on a given zone's clock, as epoch milliseconds. */
export function zonedToEpoch(y: number, mo: number, d: number, h: number, mi: number, s: number, timeZone: string): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s)
  const offset = (at: number): number => wallClock(at, timeZone).getTime() - at
  // two passes, so a time near a clock change gets the offset in force at that moment
  return wall - offset(wall - offset(wall))
}
