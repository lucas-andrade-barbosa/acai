import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { notesContract } from '@shared/contracts/notes'
import { transferContract, type TransferProgress } from '@shared/contracts/transfer'
import { defineModule, type Ctx, type MainModule } from '../../core/module'
import { autoBackup, createBackup, inspectBackup, isSafetyCopy, MIGRATIONS, recoverRestore, removeParts, restoreBackup, safetyCopies, stamp, TMP_PREFIX } from './backup'
import { day, exportNotes, noteIds } from './export'
import { Granola } from './granola'
import { demoGranola } from './granola-demo'
import { GRANOLA, Importer, importTranscript, preview, runImport, scan, type Staged } from './import'
import { realHttp, type Http } from '../../lib/http'
import { removeTree } from '../../lib/remove'

/** The system's file dialogs, behind an interface so that tests answer them. */
export interface Pickers {
  open(opts: { kind: 'files' | 'folder' | 'backup' | 'backupDir'; senderId: number }): Promise<string[]>
  save(opts: { name: string; extension: string; senderId: number }): Promise<string | null>
}

/** Electron is imported only when a dialog opens, so the rest runs without it. */
const system: Pickers = {
  async open({ kind, senderId }) {
    const { BrowserWindow, dialog } = await import('electron')
    const options: Electron.OpenDialogOptions = kind === 'files'
      ? { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Markdown, TXT, VTT, SRT, CSV, ZIP', extensions: ['md', 'markdown', 'txt', 'vtt', 'srt', 'csv', 'zip', 'json'] }] }
      : kind === 'backup' ? { properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] }
        : { properties: kind === 'backupDir' ? ['openDirectory', 'createDirectory'] : ['openDirectory'] }
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === senderId)
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  },
  async save({ name, extension, senderId }) {
    const { app, BrowserWindow, dialog } = await import('electron')
    const options: Electron.SaveDialogOptions = { defaultPath: join(app.getPath('documents'), name), filters: [{ name: extension.toUpperCase(), extensions: [extension] }] }
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === senderId)
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    return result.canceled ? null : result.filePath || null
  },
}

/** kept encrypted by the system, and never part of a backup */
const KEY = 'transfer.apikey.granola'
/** problems with one note; anything else would fail the same way on all the rest */
const ONE_NOTE = new Set(['granola_not_found', 'granola_too_large', 'granola_bad_answer'])
/** these may be about one note or about everything: asking the service again tells */
const MAYBE_ONE = new Set(['granola_unreachable', 'granola_forbidden'])

export interface Remote { http?: Http; wait?(ms: number): Promise<unknown> }

export function transferModule(pickers: Pickers = system, remote: Remote = {}): MainModule {
  let halt = new AbortController()
  /** titles of what was listed, to name a note that could not come */
  const titles = new Map<string, string>()
  let staged: { token: string; data: Staged } | null = null
  let chosenBackup: { token: string; path: string } | null = null
  let busy = false
  let importing = false
  let restoring = false
  let first: NodeJS.Timeout | undefined
  let hourly: NodeJS.Timeout | undefined

  /** one long job at a time: they all read or rewrite the whole library */
  const exclusive = async <T>(job: () => Promise<T>): Promise<T> => {
    if (busy) throw new AppError('transfer_busy', 'Wait for the current import, export or backup to finish.')
    busy = true
    try { return await job() } finally { busy = false }
  }
  const progress = (ctx: Ctx, op: TransferProgress['op']) => (done: number, total: number): void => ctx.broadcast(transferContract, 'progress', { op, done, total })
  const scheduled = async (ctx: Ctx): Promise<void> => {
    if (busy) return
    busy = true
    try { await autoBackup(ctx) } finally { busy = false }
  }

  return defineModule({
    id: 'transfer',
    migrations: MIGRATIONS,
    settings: {
      'transfer.autoBackup': z.boolean().default(false),
      'transfer.autoBackupDir': z.string().default(''),
      'transfer.autoBackupEveryDays': z.union([z.literal(1), z.literal(7)]).default(1),
      'transfer.autoBackupKeep': z.number().int().min(1).max(100).default(7),
      'transfer.lastAutoBackupAt': z.number().default(0),
      'transfer.autoBackupError': z.enum(['', 'missing_folder', 'failed']).default(''),
      /** the copy made before the last restore, offered as a way to undo it */
      'transfer.safetyCopy': z.string().default(''),
    },
    setup(ctx) {
      const choose = async (path: string) => {
        const about = await inspectBackup(ctx, path)
        chosenBackup = { token: randomUUID(), path }
        return { token: chosenBackup.token, name: basename(path), ...about }
      }
      ctx.bus.on('setting.changed', ({ key }) => {
        if (key === 'transfer.autoBackup' || key === 'transfer.autoBackupDir') void scheduled(ctx)
      })
      const granola = (key = ctx.secrets.get(KEY), signal?: AbortSignal): Granola => {
        if (!key) throw new AppError('granola_no_key', 'Give the key first.')
        // a header takes no other characters, and the failure would look like the network's
        if (!/^[\x21-\x7e]+$/.test(key)) throw new AppError('granola_bad_key', 'Granola does not accept this key.')
        return new Granola(remote.http ?? (ctx.fake ? demoGranola : realHttp), key, remote.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))), signal)
      }
      /**
       * The Granola notes that are here already, the trash included, by their id there. The value is the note here when
       * it still awaits its transcript and is not in the trash.
       */
      const here = (): Map<string, string | null> => {
        const found = new Map<string, string | null>()
        for (const r of ctx.db.all<{ id: string; v: unknown; awaiting: number }>(`SELECT id, json_extract(meta, '$.transfer.originalId') AS v,
          coalesce(json_extract(meta, '$.transfer.awaiting'), 0) AND trashed_at IS NULL AS awaiting FROM notes WHERE json_valid(meta)`)) {
          if (typeof r.v === 'string' && r.v.startsWith(GRANOLA)) found.set(r.v.slice(GRANOLA.length), r.awaiting ? r.id : null)
        }
        return found
      }
      ctx.handle(transferContract, {
        granolaStatus: () => ({ saved: ctx.secrets.get(KEY) !== null }),
        granolaForget: () => ctx.secrets.delete(KEY),
        granolaList: async ({ key, before }) => {
          const found = await granola(key).list(before)
          if (key) ctx.secrets.set(KEY, key)
          const known = here()
          if (!before) titles.clear()
          for (const n of found.items) titles.set(n.id, n.title ?? '')
          const local = new Map<string, number[]>()
          for (const r of ctx.db.all<{ title: string; at: number }>(`SELECT title, created_at AS at FROM notes WHERE title <> ''`)) {
            const name = r.title.trim().toLowerCase()
            local.set(name, [...(local.get(name) ?? []), r.at])
          }
          return {
            truncated: found.more,
            notes: found.items.map((n) => {
              const createdAt = Date.parse(n.created_at) || 0
              const imported = known.has(n.id)
              return {
                id: n.id, title: n.title ?? '', createdAt, owner: n.owner?.name || n.owner?.email || '', imported, incomplete: !!known.get(n.id),
                similar: !imported && (local.get((n.title ?? '').trim().toLowerCase()) ?? []).some((at) => Math.abs(at - createdAt) < 86_400_000),
              }
            }),
          }
        },
        granolaStop: () => halt.abort(),
        granolaImport: ({ ids, lang }) => exclusive(async () => {
          halt = new AbortController()
          const { signal } = halt
          const source = granola(undefined, signal)
          importing = true
          try {
            const importer = new Importer(ctx, [])
            const report = progress(ctx, 'import')
            const known = here(), wanted = [...new Set(ids)]
            let stopped: string | undefined
            let folders: Map<string, string[]> | null = null
            /** owners seen on a note whose own notes came: by the documentation, the key is theirs */
            const mine = new Set<string>()
            const me = lang === 'en' ? 'Me' : 'Eu'
            for (const [i, id] of wanted.entries()) {
              if (signal.aborted) { stopped = 'user'; break }
              let shared = false
              try {
                const waiting = known.get(id)
                if (known.has(id) && !waiting) importer.skip(id, 'exists')
                else {
                  const note = await source.note(id)
                  const owner = note.owner?.email?.toLowerCase() ?? ''
                  // an empty text proves nothing: taken as proof, "Me" would go to a colleague's voice in every note of theirs
                  const theirs = !!(note.private_notes_text?.trim() || note.private_notes_markdown?.trim())
                  if (theirs && owner) mine.add(owner)
                  const own = theirs || mine.has(owner)
                  if (waiting) importer.complete(waiting, note, me, own)
                  else {
                    // parents are only named in the list of folders, which is the same for every note
                    if (note.folder_membership?.length) folders ??= await source.folders().catch((e: unknown) => { shared = true; throw e })
                    const paths = (note.folder_membership ?? []).map((f) => (folders?.get(f.id)?.length ? folders.get(f.id)! : [f.name]))
                    importer.remote(note, paths, me, own)
                  }
                }
              } catch (e) {
                const code = e instanceof AppError ? e.code : 'internal'
                // only the code: a message could quote the note
                ctx.log.warn('could not import a note', { code })
                const one = !(e instanceof AppError) || ONE_NOTE.has(code) || (!shared && MAYBE_ONE.has(code) && await source.answers())
                if (signal.aborted) { stopped = 'user'; break }
                if (!one) {
                  // nothing came: say why, and only that
                  const { imported, completed, skipped, failed } = importer.result
                  if (!imported && !completed && !skipped.length && !failed.length) throw e
                  stopped = code
                  break
                }
                importer.fail(titles.get(id) || id, e instanceof AppError ? 'remote' : 'internal')
              }
              report(i + 1, wanted.length)
            }
            return { ...importer.result, ...(stopped ? { stopped } : {}) }
          } finally { importing = false }
        }),

        pickImport: async ({ kind }, { senderId }) => {
          const paths = await pickers.open({ kind, senderId })
          if (!paths.length) return null
          staged = { token: randomUUID(), data: scan(paths) }
          return preview(staged.token, staged.data)
        },
        runImport: ({ token, csv }) => exclusive(async () => {
          if (staged?.token !== token) throw new AppError('import_expired', 'Choose the files again.')
          const { data } = staged
          staged = null
          importing = true
          try { return await runImport(ctx, data, csv, progress(ctx, 'import')) } finally { importing = false }
        }),
        importTranscript: (transcript) => exclusive(async () => importTranscript(ctx, transcript)),
        dropImport: ({ token }) => { if (staged?.token === token) staged = null },

        exportAll: async ({ folderId, lang, audio }, { senderId }) => {
          if (!noteIds(ctx, folderId).length) throw new AppError('export_empty', 'There are no notes to export.')
          const dest = await pickers.save({ name: `acai-export-${day(Date.now())}.zip`, extension: 'zip', senderId })
          return dest ? exclusive(() => exportNotes(ctx, { folderId, lang, dest, audio }, progress(ctx, 'export'))) : null
        },

        backup: async ({ audio }, { senderId }) => {
          const dest = await pickers.save({ name: `acai-backup-${stamp(Date.now()).slice(0, 10)}.zip`, extension: 'zip', senderId })
          return dest ? exclusive(() => createBackup(ctx, dest, { audio }, progress(ctx, 'backup'))) : null
        },
        pickBackup: async (_input, { senderId }) => {
          const [path] = await pickers.open({ kind: 'backup', senderId })
          return path ? choose(path) : null
        },
        pickSafetyCopy: async () => {
          const path = ctx.settings.get<string>('transfer.safetyCopy')
          return isSafetyCopy(ctx, path) ? choose(path) : null
        },
        restore: async ({ token }) => {
          // what a feature is still writing would be refused by the restore, and be missing from the copy that undoes it
          const idle = (): void => { const code = ctx.busy(); if (code) throw new AppError(code, 'Something is still being written.') }
          idle()
          return exclusive(async () => {
            if (chosenBackup?.token !== token) throw new AppError('import_expired', 'Choose the files again.')
            const show = (active: boolean): void => {
              restoring = active
              ctx.broadcast(transferContract, 'restoring', { active })
            }
            show(true)
            try {
              const result = await restoreBackup(ctx, chosenBackup.path, progress(ctx, 'restore'), idle)
              chosenBackup = null
              announce(ctx)
              return result
            } finally { show(false) }
          })
        },
        restoring: () => restoring,
        safetyCopies: () => safetyCopies(ctx),
        chooseBackupDir: async (_input, { senderId }) => {
          const [dir] = await pickers.open({ kind: 'backupDir', senderId })
          if (!dir) return null
          ctx.settings.set('transfer.autoBackupDir', dir)
          return dir
        },
      })
    },
    start(ctx) {
      // leftovers of an operation the app was closed in the middle of; a restore is settled before its files are thrown away
      try {
        if (!recoverRestore(ctx)) throw new Error('not yet')
        for (const f of readdirSync(ctx.paths.userData)) if (f.startsWith(TMP_PREFIX)) removeTree(join(ctx.paths.userData, f))
        removeParts(ctx)
      } catch { ctx.log.warn('could not clear the leftovers of an earlier operation') }
      first = setTimeout(() => void scheduled(ctx), 60_000)
      hourly = setInterval(() => void scheduled(ctx), 3_600_000)
      first.unref()
      hourly.unref()
    },
    busy: () => (importing ? 'import_running' : null),
    stop() {
      halt.abort()
      clearTimeout(first)
      clearInterval(hourly)
    },
  })
}

/** After a restore everything on screen is old, and so is what features keep in memory. */
function announce(ctx: Ctx): void {
  ctx.broadcast(notesContract, 'changed', { ids: ctx.db.all<{ id: string }>('SELECT id FROM notes').map((r) => r.id) })
  ctx.broadcast(notesContract, 'foldersChanged', null)
  ctx.broadcast(notesContract, 'tagsChanged', null)
  for (const [key, value] of Object.entries(ctx.settings.all())) if (!key.startsWith('transfer.')) ctx.bus.emit('setting.changed', { key, value })
  ctx.bus.emit('library.restored', {})
}

export default transferModule()
