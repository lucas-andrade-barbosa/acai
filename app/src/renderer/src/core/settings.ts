import { create } from 'zustand'
import { appContract } from '@shared/contracts/app'
import { client, subscribe } from './api'

const api = client(appContract)
const useStore = create<{ values: Record<string, unknown> }>(() => ({ values: {} }))

export async function loadSettings(): Promise<void> {
  useStore.setState({ values: await api.settings() })
  subscribe(appContract, 'settingChanged', ({ key, value }) => useStore.setState((s) => ({ values: { ...s.values, [key]: value } })))
}
/** `const [theme, setTheme] = useSetting<'dark' | 'light'>('app.theme')` */
export function useSetting<T>(key: string): [T, (value: T) => Promise<void>] {
  const value = useStore((s) => s.values[key]) as T
  return [value, (v) => { useStore.setState((s) => ({ values: { ...s.values, [key]: v } })); return api.setSetting({ key, value: v }) }]
}
export const getSetting = <T>(key: string): T => useStore.getState().values[key] as T
