import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { notesContract } from '@shared/contracts/notes'
import { ERASE_WORD, privacyContract, RETENTION, type LeftOpen, type Retention, type RetentionKind, type StorageEntry, type RedactPreview } from '@shared/contracts/privacy'
import { defineModule, type Ctx, type MainModule } from '../../core/module'
import type { Services } from '../../core/module'
import { appLanguage } from '../../language'
import { toldMarks } from '@shared/told'
import { randomUUID } from 'node:crypto'
import type { NoteDetail } from '@shared/contracts/notes'
import { chatContract } from '@shared/contracts/chat'
import { recordingContract } from '@shared/contracts/recording'
import { fingerprints, planRedaction, redactText, writeCells, type Cell, type Plan } from './redact'
import type {} from '../../services'
import { exportAll } from './export'
import { emptyDir, totalBytes, walk } from './files'
import { AppLock, LOCK_MIGRATION } from './lock'
import { createMask, type Mask } from './mask'
import { impact, purge, type Purge, type RetentionDeps } from './retention'
import { scrub, SCRUB_MIGRATION, SCRUB_PEOPLE_MIGRATION, scrubPending } from './scrub'
import { wipeDatabase } from './tables'

export interface PrivacyService {
  /** other features ask this before showing titles or content outside the main window */
  locked(): boolean
  /** for one request to an AI service: null unless the person asked for sensitive values to be hidden from it */
  mask(): Mask | null
  /** one that lasts, for an outside program that comes back with the markers it was given; whether to hide is still what `mask` says */
  markers(first: number): Mask
  /** a transcript line as it may be stored: without personal data when the person asked for that */
  keepable?(text: string): string
}
declare module '../../core/module' { interface Services { privacy: PrivacyService } }

/** the database is rewritten only after this long with nobody typing and nothing being recorded, or on quitting */
export const SCRUB_IDLE_SECONDS = 60

/** Everything that needs Electron, so the module can run in tests. */
export interface PrivacyPorts {
  pickFolder(title: string): Promise<string | null>
  openFolder(path: string): Promise<void>
  /** clears what the pages keep on their own: local storage and cache */
  clearWebData(): Promise<void>
  /** starts the app again */
  relaunch(): void
  idleSeconds(): number
  /** the computer's own lock screen came up, or the computer is going to sleep */
  onScreenLock(fn: () => void): () => void
  now(): number
}

const RULES: Record<RetentionKind, string> = { transcripts: 'privacy.transcriptRetention', audio: 'privacy.audioRetention' }

/** how long a redaction can be taken back */
export const REDACT_UNDO_MS = 60_000
type Edited = ('title' | 'userDoc' | 'aiDoc' | 'transcript')[]

export function privacyModule(createPorts: (ctx: Ctx) => PrivacyPorts): MainModule {
  const timers: NodeJS.Timeout[] = []
  let dispose = (): void => {}
  let finish = (): void => {}
  let begin = async (): Promise<void> => {}
  return defineModule({
    id: 'privacy',
    migrations: [LOCK_MIGRATION, SCRUB_MIGRATION, SCRUB_PEOPLE_MIGRATION],
    settings: {
      'privacy.transcriptRetention': z.enum(RETENTION).default('never'),
      'privacy.audioRetention': z.enum(RETENTION).default('never'),
      /** minutes without keyboard or mouse before the app locks; 0 never */
      'privacy.lockIdleMinutes': z.number().int().min(0).max(1440).default(10),
      /** CPF, card, phone and e-mail are swapped for markers before text goes to an AI service */
      'privacy.maskSensitive': z.boolean().default(false),
      /** CPF, card, phone and e-mail are left out of the transcripts of new recordings */
      'privacy.redactTranscripts': z.boolean().default(false),
      /** the person's own consent notice; empty means the default text */
      'privacy.consentPt': z.string().max(2000).default(''),
      'privacy.consentEn': z.string().max(2000).default(''),
    },
    setup(ctx) {
      const ports = createPorts(ctx)
      // whatever any feature deletes from now on is overwritten, not just marked as free
      ctx.db.raw.exec('PRAGMA secure_delete = ON')
      const lock = new AppLock(ctx.db, ctx.secrets, ports.now, (state) => {
        ctx.broadcast(privacyContract, 'lockChanged', state)
        ctx.bus.emit('privacy.lockChanged', { locked: state.locked })
      })
      /** the markers of new lines follow the language chosen for the app */
      const written = () => { try { return appLanguage(ctx.settings) } catch { return 'pt-BR' as const } }
      const keepable = (text: string): string => (ctx.settings.get<boolean>('privacy.redactTranscripts') ? redactText(text, written()).text : text)
      ctx.provide('privacy', { locked: () => lock.locked, mask: () => (ctx.settings.get<boolean>('privacy.maskSensitive') ? createMask() : null), markers: createMask, keepable })
      const unlocked = (): void => { if (lock.locked) throw new AppError('locked', 'Unlock the app first.') }
      const recorder = () => { try { return ctx.use('recording') } catch { return null } }
      const retention: RetentionDeps = { db: ctx.db, audioDir: ctx.paths.audio, attachmentsDir: ctx.paths.attachments, recordingNote: () => recorder()?.state().noteId ?? null, now: ports.now, expiring: (ids) => ctx.bus.emit('transcripts.expiring', { ids }) }

      const recording = (): boolean => (recorder()?.state().state ?? 'idle') !== 'idle'
      const scrubNow = (): void => {
        try { scrub(ctx.db) } catch (e) { ctx.log.error('the database was not rewritten', e) }
      }
      let recordedAt = 0
      // rewriting holds the app for some seconds, which nobody at work or recording must notice
      const scrubWhenQuiet = (): void => {
        // the rewrite does not go through `run`, so nothing else stops it while a restore has the database to itself
        if (!ctx.db.writable) return
        if (recording()) { recordedAt = ports.now(); return }
        if (ports.idleSeconds() >= SCRUB_IDLE_SECONDS && ports.now() - recordedAt >= SCRUB_IDLE_SECONDS * 1000 && scrubPending(ctx.db)) scrubNow()
      }
      // during a recording or a restore the mark stays for the next start: what is being written is not all there yet
      finish = () => { if (!recording() && ctx.db.writable && scrubPending(ctx.db)) scrubNow() }
      const apply = async (kind: RetentionKind, period: Retention): Promise<Purge> => {
        const done = await purge(retention, kind, period)
        if (done.noteIds.length) {
          for (const id of done.noteIds) {
            ctx.bus.emit('note.updated', { id, fields: ['transcript'] })
            // a shared page loses it too, also when nothing else goes there by itself
            if (kind === 'transcripts') ctx.bus.emit('note.edited', { id, fields: ['transcript'] })
          }
          ctx.broadcast(notesContract, 'changed', { ids: done.noteIds })
        }
        if (done.count || done.failed) ctx.log.info('retention applied', { kind, removed: done.count, failed: done.failed })
        return done
      }
      const sweep = async (): Promise<void> => {
        // files would go while a restore is counting on them
        if (!ctx.db.writable) return
        for (const kind of ['transcripts', 'audio'] as const) {
          try { await apply(kind, ctx.settings.get(RULES[kind])) } catch (e) { ctx.log.error('retention failed', { kind, code: (e as NodeJS.ErrnoException).code }) }
        }
      }

      // a backup brings back what was kept when it was made
      ctx.bus.on('library.restored', sweep)

      const size = async (path: string): Promise<number> => (await stat(path).catch(() => null))?.size ?? 0
      const storage = async (): Promise<{ folder: string; entries: StorageEntry[] }> => {
        const database = ctx.db.get<{ file: string }>(`SELECT file FROM pragma_database_list WHERE name = 'main'`)!.file
        const entries: StorageEntry[] = [{ id: 'database', path: database, bytes: (await size(database)) + (await size(`${database}-wal`)) + (await size(`${database}-shm`)) }]
        for (const id of ['audio', 'attachments', 'logs'] as const) entries.push({ id, path: ctx.paths[id], bytes: totalBytes(await walk(ctx.paths[id])) })
        return { folder: ctx.paths.userData, entries }
      }

      let exporting = false
      const runExport = async (lang: 'pt-BR' | 'en') => {
        unlocked()
        if (exporting) throw new AppError('export_running', 'An export is already running.')
        exporting = true
        try {
          const parent = await ports.pickFolder(lang === 'en' ? 'Where to save the export' : 'Onde salvar a exportação')
          if (!parent) return null
          unlocked()
          const done = await exportAll({ db: ctx.db, userData: ctx.paths.userData, audioDir: ctx.paths.audio, attachmentsDir: ctx.paths.attachments, now: ports.now }, parent, lang)
          ctx.log.info('exported', { notes: done.notes })
          return done
        } catch (e) {
          if (e instanceof AppError) throw e
          // file system messages carry file names, which carry note titles: keep only the code
          ctx.log.warn('export failed', { code: (e as NodeJS.ErrnoException).code })
          throw new AppError('export_failed', 'The export could not be finished.')
        } finally { exporting = false }
      }

      const erase = async (confirmation: string, anyway: boolean): Promise<LeftOpen | null> => {
        if (!(Object.values(ERASE_WORD) as string[]).includes(confirmation.trim().toUpperCase())) throw new AppError('erase_unconfirmed', 'Type the confirmation word.')
        // what is on a server outlives this computer's data, and afterwards nothing here would know that it is still open
        if (!anyway) {
          let shares, folders
          try { shares = ctx.use('shareLinks') } catch { /* nothing is shared without that feature */ }
          try { folders = ctx.use('sharedFolders') } catch { /* nor are folders */ }
          // a shared folder is other people's too and stays, unless it had been asked to stop
          const left = [...((await shares?.stopAll()) ?? []), ...((await folders?.stillStopping()) ?? [])]
          // whoever forgot the password sees how many, and not what they are
          if (left.length) return { count: left.length, links: lock.locked ? [] : left.map(({ title, url, account, server }) => ({ title, url, account, server })) }
        }
        const recording = recorder()
        if (recording && recording.state().state !== 'idle') await recording.stop('erase').catch(() => ctx.log.warn('could not stop the recording'))
        // the entry that starts the app with the computer lives outside the data folder, so it is taken back first
        try {
          if (ctx.settings.get<boolean>('desktop.openAtLogin')) ctx.settings.set('desktop.openAtLogin', false)
        } catch (e) { ctx.log.warn('start with the computer was not switched off', e) }
        // while the sign-ins are still here: without them, nothing could ask Google to end the access
        try { await ctx.use('calendar').endAccess?.() } catch { /* there is no calendar feature, or it could not read a sign-in */ }
        await ports.clearWebData().catch(() => ctx.log.warn('could not clear page data'))
        wipeDatabase(ctx.db)
        // 'backups' holds the whole library as it was before each restore
        const failed = [ctx.paths.audio, ctx.paths.attachments, ctx.paths.logs, join(ctx.paths.userData, 'backups')].reduce((n, dir) => n + emptyDir(dir), 0)
        ctx.log.info('all data deleted', { failed })
        // the pages still show what was there: a locked screen stays up until the app starts again
        if (failed) throw new AppError('erase_incomplete', 'Some files could not be deleted.')
        lock.clear()
        ports.relaunch()
        return null
      }

      const latestRecording = (noteId: string): number | null => {
        // the recording feature keeps its own table; without it there are no recordings to speak of
        if (!ctx.db.get("SELECT 1 FROM sqlite_master WHERE name = 'recording_sessions'")) return null
        return ctx.db.get<{ at: number }>('SELECT started_at AS at FROM recording_sessions WHERE note_id = :noteId ORDER BY started_at DESC, rowid DESC LIMIT 1', { noteId })?.at ?? null
      }

      /** what a redaction changed, for as long as it can be taken back */
      const undoable = new Map<string, { noteId: string; cells: Cell[]; note: Plan['note']; fields: Edited; deleted: (() => void) | undefined }>()
      /** the note as it may be rewritten: not one whose words are still arriving, or that is being written from them */
      const settled = (noteId: string): NoteDetail => {
        const service = recorder()
        if (service?.state().noteId === noteId) throw new AppError('redact_recording', 'This note is being recorded.')
        // another meeting may be recorded by now, and nobody should stop that one for this
        if (service?.lingers?.(noteId)) throw new AppError('redact_words', 'The last words of this note are still being written.')
        // what is being written now would put the old words back after they were taken out
        if (ask('enhance', (s) => s.writing?.(noteId)) || ask('ask', (s) => s.reading?.(noteId)) || ask('imports', (s) => s.writing?.(noteId))) {
          throw new AppError('redact_busy', 'Something is being written from this note.')
        }
        return ctx.use('notes').get(noteId)
      }
      /** another feature may not be there */
      const ask = <K extends 'enhance' | 'ask' | 'imports'>(name: K, question: (service: Services[K]) => boolean | undefined): boolean => {
        let service: Services[K]
        try { service = ctx.use(name) } catch { return false }
        return question(service) === true
      }
      /** how a shared page of the note will stand: it follows by itself, or the person has to look */
      const linked = (noteId: string, changes: Plan['note']): RedactPreview['shared'] => {
        let link: ReturnType<Services['shareLinks']['get']>
        try { link = ctx.use('shareLinks').get(noteId) } catch { return null }
        if (!link) return null
        // the person's change of what waited because of a program sends it, with the program's words
        const goes = (): boolean => !!changes && link!.differs.some((part) => part !== 'transcript' && (part === 'title' ? 'title' : link.source === 'ai' ? 'aiDoc' : 'userDoc') in changes.after)
        if (link.byProgram && goes() && !link.signedOut && !link.held) return 'program'
        return link.older || link.signedOut || link.held || !link.source || link.others.length ? 'check' : 'updates'
      }
      const rewritten = (noteId: string, fields: Edited): void => {
        // the old words stay in the search index and in free space until the file is rewritten
        ctx.db.run('INSERT INTO privacy_scrub (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM privacy_scrub)')
        ctx.broadcast(recordingContract, 'linesRestored', { noteId })
        ctx.bus.emit('note.updated', { id: noteId, fields: ['transcript'] })
        // a shared page sends again only what it is told has changed
        ctx.bus.emit('note.edited', { id: noteId, fields })
        ctx.broadcast(notesContract, 'changed', { ids: [noteId] })
        // an open conversation is read again, or it would go on showing what was taken out of it
        ctx.broadcast(chatContract, 'threadsChanged', null)
      }

      ctx.handle(privacyContract, {
        redactPreview: ({ noteId, lang }) => {
          unlocked()
          const plan = planRedaction(ctx.db, settled(noteId), lang)
          return {
            values: plan.found,
            total: plan.lines.length,
            elsewhere: plan.cells.filter((c) => c.table !== 'segments').length + (plan.note ? 1 : 0),
            shared: linked(noteId, plan.note),
            sound: !!ctx.db.get("SELECT 1 FROM sqlite_master WHERE name = 'attachments'") && !!ctx.db.get("SELECT 1 FROM attachments WHERE note_id = :noteId AND kind = 'audio'", { noteId }),
          }
        },
        redactApply: ({ noteId, lang, values }) => {
          unlocked()
          const notes = ctx.use('notes'), chosen = new Set(values)
          const first = planRedaction(ctx.db, settled(noteId), lang, chosen, false)
          if (!first.lines.length) return { lines: 0, undo: null }
          // the note's own text goes first: what saves a version of it on the way is cleaned with the rest
          if (first.note) notes.update(noteId, first.note.after)
          const plan = planRedaction(ctx.db, notes.get(noteId), lang, chosen, false)
          const cells = [...plan.cells, ...fingerprints(ctx.db, noteId, first.note, plan.cells)]
          const deleted = ctx.db.tx(() => {
            writeCells(ctx.db, cells)
            return recorder()?.amend?.(noteId, first.clean, plan.lines.map((l) => l.id))
          })
          const fields: Edited = [...(['title', 'userDoc', 'aiDoc'] as const).filter((f) => first.note && f in first.note.after), 'transcript']
          const undo = randomUUID()
          undoable.set(undo, { noteId, cells, note: first.note, fields, deleted })
          ctx.bus.emit('note.redacted', { id: noteId, fields, undone: false })
          setTimeout(() => undoable.delete(undo), REDACT_UNDO_MS).unref()
          rewritten(noteId, fields)
          return { lines: plan.lines.length, undo }
        },
        redactUndo: ({ undo }) => {
          unlocked()
          const held = undoable.get(undo)
          if (!held) throw new AppError('redact_final', 'This can no longer be undone.')
          undoable.delete(undo)
          const notes = ctx.use('notes')
          ctx.db.tx(() => { writeCells(ctx.db, held.cells, true); held.deleted?.() })
          let fields: Edited = ['transcript']
          if (held.note) {
            const now = notes.get(held.noteId), { before, after } = held.note
            // whatever was written since stays
            const back = Object.fromEntries(Object.entries(before).filter(([field]) => JSON.stringify(now[field as keyof typeof before]) === JSON.stringify(after[field as keyof typeof after])))
            if (Object.keys(back).length) notes.update(held.noteId, back)
            // what somebody else wrote since is not the person's, and a shared page is not told that it is
            fields = held.fields.filter((f) => f === 'transcript' || f in back)
          }
          ctx.bus.emit('note.redacted', { id: held.noteId, fields: held.fields, undone: true })
          rewritten(held.noteId, fields)
        },
        storage,
        openDataFolder: () => { unlocked(); return ports.openFolder(ctx.paths.userData) },
        retentionImpact: ({ kind, period }) => impact(retention, kind, period),
        setRetention: async ({ kind, period }) => {
          unlocked()
          ctx.settings.set(RULES[kind], period)
          const { count, notes, bytes } = await apply(kind, period)
          return { count, notes, bytes }
        },
        exportAll: ({ lang }) => runExport(lang),
        eraseAll: ({ confirmation, anyway }) => erase(confirmation, anyway),
        latestRecording: ({ noteId }) => latestRecording(noteId),
        setTold: (input) => {
          unlocked()
          const notes = ctx.use('notes')
          const { meta } = notes.get(input.noteId)
          let marks = toldMarks(meta)
          if (input.what === 'told') {
            const recording = latestRecording(input.noteId)
            marks = [...marks.filter((m) => m.recording !== recording), { recording, at: Date.now(), agreedAt: null, imported: false }]
          } else if (input.what === 'remove') marks = marks.filter((m) => m.recording !== input.recording)
          else marks = marks.map((m) => (m.recording === input.recording ? { ...m, agreedAt: Date.now() } : m))
          const { told: _, untold: before, ...rest } = meta
          // without a recording of its own, a note has to keep in mind whether something is left to note
          const ownLess = input.what !== 'agreed' && latestRecording(input.noteId) === null
          const untold = ownLess ? input.what === 'remove' : before === true
          notes.update(input.noteId, { meta: marks.length ? { ...rest, told: marks, ...(untold ? { untold } : {}) } : rest })
        },
        lockState: () => lock.state(),
        lock: () => lock.lock(),
        unlock: ({ password }) => lock.unlock(password),
        setPassword: ({ password, current }) => { unlocked(); lock.setPassword(password, current) },
        removePassword: ({ password }) => { unlocked(); lock.removePassword(password) },
      })

      begin = async () => {
        dispose = ports.onScreenLock(() => lock.lock())
        timers.push(setInterval(() => {
          const minutes = ctx.settings.get<number>('privacy.lockIdleMinutes')
          if (minutes && !lock.locked && ports.idleSeconds() >= minutes * 60) lock.lock()
        }, 5_000))
        timers.push(setInterval(() => void sweep(), 6 * 3_600_000))
        timers.push(setInterval(scrubWhenQuiet, 5_000))
        await sweep()
      }
    },
    start() { return begin() },
    stop() { timers.splice(0).forEach(clearInterval); finish(); dispose() },
  })
}
