const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))

/** Whether `at` falls in the quiet window, which may cross midnight. */
export function isQuiet(at: number, from: string, to: string): boolean {
  const d = new Date(at)
  const now = d.getHours() * 60 + d.getMinutes()
  const a = minutes(from), b = minutes(to)
  return a <= b ? now >= a && now < b : now >= a || now < b
}
