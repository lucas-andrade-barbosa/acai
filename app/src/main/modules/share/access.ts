import type { ShareAccess, ShareSource, Visibility } from '@shared/contracts/share'

/** What a link shows, and to whom. */
export interface State extends ShareAccess { source: ShareSource | null }
/** The most a link may be showing: more than one part when an answer is missing. */
export interface Reach extends ShareAccess { parts: ShareSource[] }

const RANK: Record<Visibility, number> = { private: 0, workspace: 1, public: 2 }
export const wider = (a: Visibility, b: Visibility): Visibility => (RANK[a] >= RANK[b] ? a : b)

export const reachOf = ({ source, ...access }: State): Reach => ({ ...access, parts: source ? [source] : ['ai', 'mine'] })
export const widest = (a: Reach, b: Reach): Reach => ({
  visibility: wider(a.visibility, b.visibility), transcript: a.transcript || b.transcript,
  expiresAt: a.expiresAt === null || b.expiresAt === null ? null : Math.max(a.expiresAt, b.expiresAt),
  people: [...new Set([...a.people, ...b.people])], parts: [...new Set([...a.parts, ...b.parts])],
})

/** The parts of a change that only take away, for when the whole of it is refused. Null when it takes nothing away, or also gives. */
export function takesAway(from: State, to: State): { visibility?: Visibility; transcript?: null; people?: string[] } | null {
  const added = to.people.some((p) => !from.people.includes(p))
  if (RANK[to.visibility] > RANK[from.visibility] || (to.transcript && !from.transcript) || to.source !== from.source || to.expiresAt !== from.expiresAt) return null
  if (added && to.visibility === 'private') return null
  const less = {
    ...(to.visibility !== from.visibility ? { visibility: to.visibility } : {}),
    ...(!to.transcript && from.transcript ? { transcript: null } : {}),
    ...(!added && to.people.length < from.people.length ? { people: to.people } : {}),
  }
  return Object.keys(less).length ? less : null
}
