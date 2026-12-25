import type { ReaderBridge } from '../../../preload/reader'
import { readText } from './read'
import { FileProblem, type FileText } from './types'

declare global { interface Window { acaiReader: ReaderBridge; readText?: () => Promise<FileText | { code: string }> } }

/** Main calls this once the page is there. */
window.readText = async () => {
  const { name, data } = await window.acaiReader.file()
  try { return await readText(new Uint8Array(data), name) } catch (e) { return { code: e instanceof FileProblem ? e.code : 'broken' } }
}
