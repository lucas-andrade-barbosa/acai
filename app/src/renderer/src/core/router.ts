import { create } from 'zustand'

interface RouterState { path: string; stack: string[]; index: number; go(path: string, opts?: { replace?: boolean }): void; back(): void; forward(): void }
const decode = (text: string, how = decodeURIComponent): string | null => { try { return how(text) } catch { return null } }
const start = decode(window.location.hash.slice(1), decodeURI) || '/'

/** An in-memory history: paths look like `/note/<id>?tab=transcript`. */
export const useRouter = create<RouterState>((set, get) => ({
  path: start, stack: [start], index: 0,
  go: (path, opts) => {
    const { stack, index } = get()
    if (stack[index] === path) return
    const next = [...stack.slice(0, opts?.replace ? index : index + 1), path].slice(-100)
    set({ path, stack: next, index: next.length - 1 })
  },
  back: () => { const { stack, index } = get(); if (index > 0) set({ index: index - 1, path: stack[index - 1]! }) },
  forward: () => { const { stack, index } = get(); if (index < stack.length - 1) set({ index: index + 1, path: stack[index + 1]! }) },
}))
export const go = (path: string, opts?: { replace?: boolean }): void => useRouter.getState().go(path, opts)

/** Matches `/folder/:id` against a path; null when it does not fit or is badly written. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/'), b = path.split('?')[0]!.split('/')
  if (a.length !== b.length) return null
  const params: Record<string, string> = {}
  for (const [i, part] of a.entries()) {
    if (part.startsWith(':')) {
      const value = decode(b[i]!)
      if (value === null) return null
      params[part.slice(1)] = value
    }
    else if (part !== b[i]) return null
  }
  return params
}
export const queryOf = (path: string): URLSearchParams => new URLSearchParams(path.split('?')[1] ?? '')
