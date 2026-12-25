import { useCallback, useEffect, useRef, useState } from 'react'

export interface Query<T> { data: T | undefined; error: Error | null; loading: boolean; reload: () => void }

/** Loads on mount and whenever `key` changes. An older answer never replaces a newer one, and old data stays visible while reloading. */
export function useQuery<T>(key: string | null, load: () => Promise<T>): Query<T> {
  const [state, set] = useState<{ key: string | null; data?: T; error: Error | null; loading: boolean }>({ key, error: null, loading: key !== null })
  const latest = useRef(0)
  const fn = useRef(load)
  useEffect(() => { fn.current = load })
  const reload = useCallback(() => {
    if (key === null) return
    const run = ++latest.current
    fn.current().then(
      (data) => { if (run === latest.current) set({ key, data, error: null, loading: false }) },
      (error: Error) => { if (run === latest.current) set((s) => ({ key, ...(s.key === key && s.data !== undefined ? { data: s.data } : {}), error, loading: false })) },
    )
  }, [key])
  useEffect(() => { reload(); return () => { latest.current++ } }, [reload])
  const fresh = state.key === key
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : null, loading: fresh ? state.loading : key !== null, reload }
}
