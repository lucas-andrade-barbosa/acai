import { create } from 'zustand'
import { appContract } from '@shared/contracts/app'
import { client, subscribe } from './api'

const api = client(appContract)
const useStore = create<{ values: Record<string, unknown> }>(() => ({ values: {} }))

export async function loadSettings(): Promise<void> {
  useStore.setState({ values: await api.settings() })
  subscribe(appContract, 'settingChanged', ({ key, value }) => { if (announced(key)) put(key, value) })
}
const put = (key: string, value: unknown): void => useStore.setState((s) => ({ values: { ...s.values, [key]: value } }))

/**
 * How many of this window's own changes of a setting are still to be announced back to it. Until the last one is, what comes is
 * older than what the screen has, and would take letters out of a text that is being typed.
 */
const due = new Map<string, number>()
/** One less to come; whether that was the last. */
function announced(key: string): boolean {
  const left = (due.get(key) ?? 0) - 1
  if (left > 0) due.set(key, left)
  else due.delete(key)
  return left <= 0
}
export async function setSetting(key: string, value: unknown): Promise<void> {
  due.set(key, (due.get(key) ?? 0) + 1)
  put(key, value)
  // one that is refused is never announced
  try { await api.setSetting({ key, value }) } catch (e) { announced(key); throw e }
}
/** `const [theme, setTheme] = useSetting<'dark' | 'light'>('app.theme')` */
export function useSetting<T>(key: string): [T, (value: T) => Promise<void>] {
  const value = useStore((s) => s.values[key]) as T
  return [value, (v) => setSetting(key, v)]
}
export const getSetting = <T>(key: string): T => useStore.getState().values[key] as T
