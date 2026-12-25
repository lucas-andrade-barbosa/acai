/** What is going on, kept outside the page so that leaving Settings does not lose it. */
import { create } from 'zustand'
import { importsContract } from '@shared/contracts/imports'
import {
  RETURNS, transferContract, type BackupResult, type DateOrder, type CsvMapping, type ExportResult, type ImportPreview, type ImportResult, type RestoreResult, type TransferProgress,
} from '@shared/contracts/transfer'
import { client } from '../../core/api'
import { currentLang, t } from '../../core/i18n'
import { confirm, toast, toastError } from '../../ui'

export const transfer = client(transferContract)

export interface CsvChoice { include: boolean; mapping: CsvMapping; dateOrder: DateOrder }
interface State {
  running: TransferProgress['op'] | null
  progress: TransferProgress | null
  preview: ImportPreview | null
  choices: Record<string, CsvChoice>
  imported: ImportResult | null
  exported: ExportResult | null
  saved: BackupResult | null
  restored: RestoreResult | null
  /** the dialog that brings notes from Granola is open */
  granola: boolean
  /** an import from Granola is running, which can be stopped */
  stoppable: boolean
}
export const useTransfer = create<State>(() => ({ running: null, progress: null, preview: null, choices: {}, imported: null, exported: null, saved: null, restored: null, granola: false, stoppable: false }))
const set = useTransfer.setState

export const size = (bytes: number): string => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`)

/** Runs one long operation at a time and reports what goes wrong. */
async function run<T>(op: TransferProgress['op'], job: () => Promise<T>): Promise<T | undefined> {
  if (useTransfer.getState().running) return
  set({ running: op, progress: null })
  try { return await job() } catch (e) { toastError(e) } finally { set({ running: null, progress: null }) }
}

export async function pickImport(kind: 'files' | 'folder'): Promise<void> {
  try {
    const preview = await transfer.pickImport({ kind })
    if (!preview) return
    set({ preview, imported: null, choices: Object.fromEntries(preview.csv.map((c) => [c.key, { include: c.include, mapping: c.mapping, dateOrder: c.dateOrder ?? 'dmy' }])) })
  } catch (e) { toastError(e) }
}
export function closePreview(): void {
  const { preview } = useTransfer.getState()
  if (preview) void transfer.dropImport({ token: preview.token })
  set({ preview: null })
}
export async function startImport(): Promise<void> {
  const { preview, choices } = useTransfer.getState()
  if (!preview) return
  set({ preview: null })
  const result = await run('import', () => transfer.runImport({ token: preview.token, csv: choices }))
  if (!result) return
  set({ imported: result })
  toast(t('transfer.result.imported', { n: result.imported }))
}

export async function importGranola(ids: string[]): Promise<void> {
  set({ granola: false, imported: null, stoppable: true })
  const result = await run('import', () => transfer.granolaImport({ ids, lang: currentLang() }))
  set({ stoppable: false })
  if (!result) return
  set({ imported: result })
  toast(t('transfer.result.imported', { n: result.imported }))
}

export async function exportAll(folderId: string | null, audio: boolean): Promise<void> {
  set({ exported: null })
  const result = await run('export', () => transfer.exportAll({ folderId, lang: currentLang(), audio }))
  if (result) set({ exported: result })
}

export async function saveBackup(audio: boolean): Promise<void> {
  set({ saved: null })
  const result = await run('backup', () => transfer.backup({ audio }))
  if (result) set({ saved: result })
}

/** `undo` restores the copy made before the last restore instead of asking for a file. */
export async function restoreBackup({ undo = false } = {}): Promise<void> {
  try {
    const found = await (undo ? transfer.pickSafetyCopy() : transfer.pickBackup())
    if (!found) return
    const date = new Date(found.createdAt).toLocaleString(currentLang(), { dateStyle: 'long', timeStyle: 'short' })
    // what was deleted for good comes back with an older backup, and the person decides knowing it
    const back = RETURNS.filter((k) => found.returns[k]).map((k) => t(`transfer.returns.${k}`, { n: found.returns[k] }))
    // one that waits for its service does not hold the restore back, and does not survive it
    const stops = (await client(importsContract).list()).filter((j) => j.state !== 'failed' && j.state !== 'gaps').map((j) => j.name)
    const body = [t('transfer.restore.body', { name: found.name, date, n: found.notes, size: size(found.copyBytes) }), ...(back.length ? [t('transfer.restore.returns', { what: new Intl.ListFormat(currentLang()).format(back) })] : []),
      ...(stops.length ? [t('transfer.restore.stops', { names: new Intl.ListFormat(currentLang()).format(stops) })] : [])].join(' ')
    const yes = await confirm({ title: t('transfer.restore.ask'), body, confirm: t('transfer.restore.confirm'), danger: true })
    if (!yes) return
    set({ restored: null, imported: null, exported: null })
    const result = await run('restore', () => transfer.restore({ token: found.token }))
    if (!result) return
    set({ restored: result })
    toast(t('transfer.restore.done', { n: result.notes }))
  } catch (e) { toastError(e) }
}
