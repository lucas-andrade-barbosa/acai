import { contextBridge, ipcRenderer } from 'electron'

/** All that the hidden page that reads files can reach: the file it was opened for, and a place for its sound. */
const ask = async (method: string, input?: unknown): Promise<unknown> => {
  const r = await ipcRenderer.invoke('acai:invoke', `decode.${method}`, input) as { ok: true; value: unknown } | { ok: false; error: { code: string } }
  if (!r.ok) throw new Error(r.error.code)
  return r.value
}
const bridge = {
  size: () => ask('size') as Promise<number>,
  read: (start: number, end: number) => ask('read', { start, end }) as Promise<Uint8Array>,
  /** `at` counts samples from the start of the file; 0 begins again */
  sound: (at: number, pcm: Int16Array) => ask('sound', { at, pcm }) as Promise<void>,
}
contextBridge.exposeInMainWorld('acaiFile', bridge)
export type FileBridge = typeof bridge
