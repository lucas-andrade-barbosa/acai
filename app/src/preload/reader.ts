import { contextBridge, ipcRenderer } from 'electron'

/** All that the hidden page that reads a document can reach: the document it was opened for. */
const bridge = {
  file: async (): Promise<{ name: string; data: Uint8Array }> => {
    const r = await ipcRenderer.invoke('acai:invoke', 'reader.file', undefined) as { ok: true; value: { name: string; data: Uint8Array } } | { ok: false; error: { code: string } }
    if (!r.ok) throw new Error(r.error.code)
    return r.value
  },
}
contextBridge.exposeInMainWorld('acaiReader', bridge)
export type ReaderBridge = typeof bridge
