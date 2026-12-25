/** Folds case and accents one character at a time, so a position in the folded text is the same position in the original. */
export const fold = (text: string): string => Array.from({ length: text.length }, (_, i) => {
  const c = text[i]!.normalize('NFD')[0]!.toLowerCase()
  return c.length === 1 ? c : text[i]!
}).join('')

/** True when every word of `query` starts a word of `text` (or is inside one, from three letters on). */
export function matches(text: string, query: string): boolean {
  const t = fold(text), words = t.split(/[^\p{L}\p{N}]+/u)
  return fold(query).split(/\s+/).filter(Boolean).every((q) => words.some((w) => w.startsWith(q)) || (q.length > 2 && t.includes(q)))
}
/** 65000 -> `1:05`, 3700000 -> `1:01:40` */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  const two = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}
