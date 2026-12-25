/** more pairs to compare than this and only the ends are looked at, so a long text does not hold the app */
const MOST = 1_000_000

/** The items two rows have in common, in order, as pairs of places. */
export function common(a: string[], b: string[]): [number, number][] {
  const start: [number, number][] = [], end: [number, number][] = [], middle: [number, number][] = []
  while (start.length < Math.min(a.length, b.length) && a[start.length] === b[start.length]) start.push([start.length, start.length])
  const s = start.length
  while (end.length < Math.min(a.length, b.length) - s && a[a.length - 1 - end.length] === b[b.length - 1 - end.length]) end.push([a.length - 1 - end.length, b.length - 1 - end.length])
  const n = a.length - s - end.length, m = b.length - s - end.length
  if (n && m && n * m <= MOST) {
    const best = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i]![j] = a[s + i] === b[s + j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!)
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[s + i] === b[s + j]) middle.push([s + i++, s + j++])
      else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++
      else j++
    }
  }
  return [...start, ...middle, ...end.reverse()]
}
