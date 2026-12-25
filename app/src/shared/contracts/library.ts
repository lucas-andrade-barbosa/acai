import { z } from 'zod'
import { defineContract, method } from '../contract'
import type { NoteSummary } from '../types'

/** In snippets, matched words sit between these two characters, so the interface can highlight them without parsing HTML. */
export const MARK_OPEN = '\u0001', MARK_CLOSE = '\u0002'

export interface SearchHit {
  note: NoteSummary
  /** the best passage of the title and notes; empty when only the transcript matched */
  snippet: string
  passages: { segmentId: string; startMs: number; speaker: string | null; snippet: string }[]
}

/** how long the text of a search may be */
export const MOST_QUERY = 500

export const libraryContract = defineContract('library', {
  /** full text over titles, notes and transcripts; accents and case are ignored, the last word may be incomplete, and words between quotes must follow each other */
  search: method(z.object({
    query: z.string().max(MOST_QUERY), folderId: z.string().optional(), tagId: z.string().optional(), personId: z.string().optional(), companyId: z.string().optional(),
    from: z.number().optional(), to: z.number().optional(), limit: z.number().int().min(1).max(100).default(30),
  })).returns<SearchHit[]>(),
}, {})
