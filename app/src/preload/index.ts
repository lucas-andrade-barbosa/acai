import { contextBridge, ipcRenderer } from 'electron'

type Listener = (payload: unknown) => void
const listeners = new Map<string, Set<Listener>>()
ipcRenderer.on('acai:event', (_e, channel: string, payload: unknown) => { for (const fn of listeners.get(channel) ?? []) fn(payload) })

const bridge = {
  invoke: (channel: string, input: unknown): Promise<unknown> => ipcRenderer.invoke('acai:invoke', channel, input),
  on: (channel: string, fn: Listener): (() => void) => {
    const set = listeners.get(channel) ?? new Set()
    listeners.set(channel, set.add(fn))
    return () => { set.delete(fn) }
  },
}
contextBridge.exposeInMainWorld('acai', bridge)
export type Bridge = typeof bridge
