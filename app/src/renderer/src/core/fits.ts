/**
 * What a settings field stored on leaving may keep, as typed so far: undefined while it is not valid, so the value
 * stored before stays.
 */
export const portIn = (typed: string): number | undefined => (/^\d+$/.test(typed) && Number(typed) >= 1024 && Number(typed) <= 65_535 ? Number(typed) : undefined)

/** Tokens a local model takes at once. */
export function windowIn(typed: string): number | undefined {
  const n = Math.round(Number(typed))
  return n >= 2000 && n <= 1_000_000 ? n : undefined
}

export function modelIn(typed: string): string | undefined {
  const name = typed.trim()
  return name && name.length <= 200 ? name : undefined
}

/** One word or name to a line, or between commas; an empty list is a valid one. */
export const wordsIn = (typed: string): string[] => [...new Set(typed.split(/[\n,;]+/).map((w) => w.trim().slice(0, 80)).filter(Boolean))].slice(0, 200)
