/** Semantic versions (`1.2.3`, `v1.2.3-beta.2`, `1.2.3+build`) and their order. */
export interface Version { core: number[]; pre: string[] }

const PATTERN = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(text: string): Version | null {
  const m = PATTERN.exec(text)
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] } : null
}
export const formatVersion = (v: Version): string => v.core.join('.') + (v.pre.length ? `-${v.pre.join('.')}` : '')

const numeric = (s: string): boolean => /^\d+$/.test(s)

/** Negative when `a` is older than `b`. A pre-release comes before its release; build tags do not count. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i]! - b.core[i]!
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]!, y = b.pre[i]!
    if (x === y) continue
    if (numeric(x) && numeric(y)) return Number(x) - Number(y)
    if (numeric(x) !== numeric(y)) return numeric(x) ? -1 : 1
    return x < y ? -1 : 1
  }
  return a.pre.length - b.pre.length
}
