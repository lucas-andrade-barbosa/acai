import { go, queryOf, useRouter } from '../../core/router'

/** Changes one part of a note's address (`panel`, `view`) and keeps the rest. */
export function goWith(id: string, change: Record<string, string | null>): void {
  const q = queryOf(useRouter.getState().path)
  for (const [k, v] of Object.entries(change)) if (v === null) q.delete(k); else q.set(k, v)
  go(`/note/${id}${q.size ? `?${q}` : ''}`, { replace: true })
}
