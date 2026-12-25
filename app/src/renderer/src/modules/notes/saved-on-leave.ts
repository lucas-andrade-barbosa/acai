import { useEffect, useMemo } from 'react'
import { autosaveFor } from './autosave'

/**
 * For a field stored when it is left, not at each key, that quitting or closing the window must not lose.
 * `hold` takes what would be stored if the app closed now, undefined for nothing fit to store; `keep` stores at once.
 */
export function useSavedOnLeave<T>(key: string, save: (value: T) => Promise<unknown>) {
  const saver = useMemo(() => autosaveFor<T>(key, async (value) => { await save(value) }, null), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { void saver.flush() }, [saver])
  return {
    hold(value: T | undefined): void {
      if (value !== undefined) return saver.change(value)
      saver.discard()
      void saver.flush()
    },
    keep(value?: T): void {
      if (value !== undefined) saver.change(value)
      void saver.flush()
    },
  }
}
