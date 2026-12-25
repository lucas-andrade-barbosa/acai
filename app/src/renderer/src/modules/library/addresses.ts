import { MOST_QUERY, type SearchHit } from '@shared/contracts/library'
import { matches } from '@shared/text'

/** A note, opened at a line of its transcript when one is given. */
export const noteAt = (noteId: string, line?: SearchHit['passages'][number]): string =>
  line ? `/note/${noteId}?${new URLSearchParams({ panel: 'transcript', line: line.segmentId, t: String(line.startMs) })}` : `/note/${noteId}`
/** The search page with something typed; what is longer than a search may be is left out. */
export const searchFor = (query: string): string => `/search?${new URLSearchParams({ q: query.slice(0, MOST_QUERY) })}`

/** What the palette shows of a note found, nothing when its title says it all, and where choosing it leads: to the line shown, if it is one. */
export function preview({ note, snippet, passages: [line] }: SearchHit, query: string): { snippet?: string; path: string } {
  if (matches(note.title, query)) return { path: noteAt(note.id) }
  if (snippet || !line) return { ...(snippet ? { snippet } : {}), path: noteAt(note.id) }
  return { snippet: line.snippet, path: noteAt(note.id, line) }
}
