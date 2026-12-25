const CUE = /^[ \t]*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{3}[ \t]+-->[ \t]+\S/m
const TIME = /^[[(]?(?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?[\])]?(?:[\s:\u2013|-]|$)/
const NAME = /^(?:[[(]?(?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?[\])]?\s*[-\u2013|]?\s*)?(\p{L}[^:([]{0,59}?)\s*(?:[[(](?:\d{1,3}:)?\d{1,2}:\d{2}[\])]\s*)?:\s+\S/u

/** Whether a text reads as a transcript: subtitles, or mostly turns that begin with a time or with a name that comes back. */
export function looksLikeTranscript(text: string): boolean {
  if (CUE.test(text)) return true
  const rows = text.slice(0, 200_000).split('\n').map((l) => l.trim()).filter(Boolean)
  if (rows.length < 4) return false
  if (rows.filter((r) => TIME.test(r)).length >= rows.length / 2) return true
  // "Price: 10" and "Date: today" are not people speaking: speakers come back
  const names = rows.flatMap((r) => NAME.exec(r)?.[1]?.toLowerCase() ?? [])
  return names.length >= rows.length / 2 && new Set(names).size <= names.length / 2
}
