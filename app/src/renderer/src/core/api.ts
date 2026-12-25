import { useEffect, useRef } from 'react'
import { AppError, type Client, type Contract, type IpcResult } from '@shared/contract'
import type { Bridge } from '../../../preload'

declare global { interface Window { acai: Bridge } }

/** A typed client for a contract: `const notes = client(notesContract); await notes.list({})`. Failures throw an AppError with a `code`. */
export function client<C extends Contract>(contract: C): Client<C> {
  return new Proxy({} as Client<C>, {
    get: (_t, name: string) => async (input: unknown) => {
      const r = (await window.acai.invoke(`${contract.name}.${name}`, input)) as IpcResult
      if (r.ok) return r.value
      throw new AppError(r.error.code, r.error.message)
    },
  })
}
export function subscribe<C extends Contract, K extends keyof C['events'] & string>(contract: C, event: K, fn: (payload: C['events'][K]) => void): () => void {
  return window.acai.on(`${contract.name}:${event}`, fn as (p: unknown) => void)
}
/** Listens while the component is mounted. */
export function useEvent<C extends Contract, K extends keyof C['events'] & string>(contract: C, event: K, fn: (payload: C['events'][K]) => void): void {
  const ref = useRef(fn)
  useEffect(() => { ref.current = fn })
  useEffect(() => subscribe(contract, event, (p) => ref.current(p)), [contract, event])
}
