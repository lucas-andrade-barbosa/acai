import { app, powerMonitor, shell, systemPreferences } from 'electron'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { againContract } from '@shared/contracts/again'
import { attachmentsContract } from '@shared/contracts/attachments'
import { captureContract, type CaptureOrder, type CaptureResult } from '@shared/contracts/capture'
import { BY_ITSELF, recordingContract as contract } from '@shared/contracts/recording'
import { openSoundSettings } from '../../core/linux'
import { defineModule, type Ctx } from '../../core/module'
import { hearsComputer, macVersion, paneLink } from '../../lib/mac-access'
import { Again, AGAIN_MIGRATION, type How } from './again'
import { ElectronSource, micAccess, type SoundAccess } from './capture'
import { FakeRecogniser, FakeSource } from './fake'
import { loudness } from './level'
import type { AudioSource, Hearing } from './ports'
import { Recorder } from './recorder'
import { personName, RECORDING_MIGRATIONS, RecordingStore } from './store'
import { NoRoom, Tapes } from './tape'

/**
 * Lets another feature listen for a moment without recording. A recording that starts takes the devices back: `taken` is called,
 * or the call fails with `capture_cancelled` when nothing was open yet. Aborting `signal` does the same.
 */
export interface SoundService { borrow(on: Hearing, taken: () => void, signal?: AbortSignal): Promise<{ close(): Promise<void> }> }
declare module '../../core/module' { interface Services { sound: SoundService } }

const macAccess = (ctx: Ctx, computer: boolean): SoundAccess => ({
  mic: micAccess,
  askMic: () => systemPreferences.askForMediaAccess('microphone'),
  hearsComputer: computer,
  computer: () => {
    const known = ctx.settings.get<{ version: string; heard: boolean } | null>('recording.computerHeard')
    return known?.version !== app.getVersion() ? 'unknown' : known.heard ? 'heard' : 'open'
  },
  setComputer: (known) => ctx.settings.set('recording.computerHeard', known === 'unknown' ? null : { version: app.getVersion(), heard: known === 'heard' }),
})

let recorder: Recorder | undefined
let rereading: Again | undefined
let electron: ElectronSource | undefined
let asleep: (() => void) | undefined
let hush: (() => void) | undefined
let resume: (() => void) | undefined

export default defineModule({
  id: 'recording',
  migrations: [...RECORDING_MIGRATIONS, AGAIN_MIGRATION],
  settings: {
    /** off until the person turns it on: opening the devices is not yet known to be safe on every computer */
    'recording.enabled': z.boolean().default(false),
    'recording.microphone': z.string().default('default'),
    /** its name, because the ids are new each time the app starts */
    'recording.microphoneName': z.string().max(300).default(''),
    'recording.systemSound': z.boolean().default(true),
    'recording.echoCancellation': z.boolean().default(true),
    /** minutes without words after which it asks whether to go on, and after as many again without an answer ends; 0 never does */
    'recording.silence': z.number().int().min(0).max(240).default(10),
    'recording.remind': z.boolean().default(true),
    /** the sound itself, not only the words; off, as it is much more than most people want to keep */
    'recording.keepSound': z.boolean().default(false),
    /** only on macOS: the version of the app that was let to hear the computer, and whether it did; another version may be asked about anew */
    'recording.computerHeard': z.object({ version: z.string(), heard: z.boolean() }).nullable().default(null),
  },
  setup(ctx) {
    const order = (): CaptureOrder => ({ microphone: ctx.settings.get('recording.microphone'), name: ctx.settings.get('recording.microphoneName'), system: ctx.settings.get('recording.systemSound'), echo: ctx.settings.get('recording.echoCancellation') })
    const demo = new FakeSource()
    if (ctx.fake) (globalThis as { acaiSound?: FakeSource }).acaiSound = demo
    const mac = macVersion()
    const real = electron = new ElectronSource(order, ctx.log, mac ? macAccess(ctx, hearsComputer(mac)) : undefined)
    const source: AudioSource = ctx.fake ? demo : {
      open: async (on, signal) => {
        if (!ctx.settings.get('recording.enabled')) throw new AppError('capture_off', 'Recording with the microphone is turned off.')
        return real.open(on, signal)
      },
    }
    const tapes = new Tapes(ctx.db, ctx.paths.audio, (noteId) => { ctx.broadcast(contract, 'soundChanged', { noteId }); ctx.broadcast(attachmentsContract, 'changed', { noteId }) })
    const store = new RecordingStore(ctx.db)
    const speech = () => { try { return ctx.use('speech') } catch { return null } }
    const coming = (): boolean => speech()?.coming?.() ?? false
    const keepable = (text: string): string => { try { return ctx.use('privacy').keepable?.(text) ?? text } catch { return text } }
    const r: Recorder = recorder = new Recorder({
      clean: keepable,
      awaited: coming,
      able: () => !!speech()?.here?.(),
      owed: (noteId, sounds) => { const owed = owedOf(noteId); return sounds.length > 0 && sounds.every((id) => owed.includes(id)) },
      hold: (noteId, reason) => { if (!waits(noteId)) return false; held.set(noteId, reason); return true },
      // also after the app was closed; without a model, now or soon, nothing is being written
      unread: () => coming() || speech()?.here?.() ? tapes.owed().map((s) => s.noteId) : [],
      keep: (noteId, startMs) => {
        // without a model the words are only in the sound, and the app may be closed before they are written
        const owed = coming(), wanted = ctx.settings.get<boolean>('recording.keepSound')
        if (!owed && !wanted) return null
        const broke = (e: unknown, id?: string): void => {
          ctx.log.error('the sound can no longer be kept', e)
          if (id) r.letGoOfSound(id, true)
          ctx.broadcast(contract, 'soundNotKept', { noteId, full: e instanceof NoRoom || (e as { code?: string }).code === 'ENOSPC' })
        }
        try { return tapes.start(noteId, startMs, broke, owed, wanted) } catch (e) { broke(e); return null }
      },
      store, bus: ctx.bus, log: ctx.log,
      notes: () => ctx.use('notes'), source: () => ({ open: async (on, signal) => { await endTest(); return source.open(on, signal) } }), silenceMs: () => ctx.settings.get<number>('recording.silence') * 60_000, person: (n) => personName(ctx.settings, n), importing: (id) => { try { return ctx.use('imports').has(id) } catch { return false } }, recogniser: () => {
        let speech: ReturnType<typeof ctx.use<'speech'>> | null = null
        try { speech = ctx.use('speech') } catch (e) { if (!ctx.fake) throw e }
        return speech?.live() ?? new FakeRecogniser()
      },
      tell: {
        changed: (s) => { ctx.broadcast(contract, 'changed', s); if (s.state === 'idle') setImmediate(catchUp) },
        levels: (l) => ctx.broadcast(contract, 'levels', l),
        line: (s) => ctx.broadcast(contract, 'line', s),
        removed: (noteId, ids) => ctx.broadcast(contract, 'linesRemoved', { noteId, ids }),
        droppedOn: (s) => again.droppedOn(s),
        amended: (noteId, lines, change) => again.amended(noteId, lines, change),
        restored: (noteId) => ctx.broadcast(contract, 'linesRestored', { noteId }),
        lost: (noteId) => ctx.broadcast(contract, 'wordsLost', { noteId }),
        ended: (noteId, code) => ctx.broadcast(contract, 'soundEnded', { noteId, code }),
        whole: (noteId, sounds) => { written(noteId, sounds).catch((e: unknown) => ctx.log.error('sound no longer needed was not deleted', e)) },
      },
    })
    ctx.provide('recording', Object.assign(r, { keepsSound: () => ctx.settings.get<boolean>('recording.keepSound') || coming() || !!r.snapshot().keeping, waitsForWords: (noteId: string) => waits(noteId) }))
    /** the person changed the transcript on the screen */
    const edited = (id: string | null): void => { if (id) ctx.bus.emit('note.edited', { id, fields: ['transcript'] }) }
    const again: Again = rereading = new Again({
      db: ctx.db, store, tapes, bus: ctx.bus, log: ctx.log, reread: () => ctx.use('reread'), title: (id) => ctx.use('notes').get(id).title,
      recording: () => r.state().state !== 'idle', recorded: (noteId) => r.state().noteId === noteId || r.lingers(noteId), label: (voice) => r.label(voice), keepable,
      tell: {
        // however a reading ended, the sound that waited for its turn goes next
        changed: (noteId) => { ctx.broadcast(againContract, 'changed', { noteId }); if (!again.running()) setImmediate(catchUp) }, done: (e) => ctx.broadcast(againContract, 'done', e), failed: (e) => ctx.broadcast(againContract, 'failed', e),
        lines: (noteId) => ctx.broadcast(contract, 'linesRestored', { noteId }),
      },
    })

    // ---- sound whose words waited for a model
    const told = (): void => ctx.broadcast(contract, 'changed', r.snapshot())
    const owedOf = (noteId: string): string[] => tapes.owed(noteId).map((s) => s.id)
    /** The words are there, so the sound goes, unless the person wanted it kept then or wants that now. */
    const written = async (noteId: string, sounds: string[]): Promise<void> => {
      const owed = tapes.owed(noteId).filter((s) => sounds.includes(s.id)), stays = (s: { keep: boolean }): boolean => s.keep || ctx.settings.get<boolean>('recording.keepSound'), goes = owed.filter((s) => !stays(s))
      if (!owed.length) return
      tapes.settleOwed(owed.filter(stays).map((s) => s.id))
      if (goes.length) await tapes.remove(noteId, goes.map((s) => s.id))
      told()
      release()
    }
    /** as the app closes: whether sound would still have been read, as the modules stop in any order */
    let leaving: { readable: boolean } | null = null
    /** what was tried did not work, and trying it again at once would not either */
    let stuck = false
    const readable = (): boolean => leaving ? leaving.readable : !stuck && (coming() || !!speech()?.here?.())
    ctx.bus.on('app.quitting', () => { leaving = { readable: readable() } })
    /** Part of this meeting is only in its sound, and is going to be read. */
    const waits = (noteId: string): boolean => owedOf(noteId).length > 0 && readable()
    /** Notes whose end is told once their sound was read, so that nothing is written from half a meeting; and why each ended. */
    const held = new Map<string, string>()
    const release = (): void => {
      if (leaving) return
      for (const [noteId, reason] of [...held]) {
        if (waits(noteId)) continue
        held.delete(noteId)
        // a recording that goes on, or that the person has not ended yet, tells it itself
        if (!ctx.use('notes').exists(noteId) || r.state().noteId === noteId || r.lingers(noteId) || store.unsettled().some((s) => s.noteId === noteId)) continue
        ctx.bus.emit('recording.settled', { noteId, reason })
      }
    }
    /** What the app was closed on, or what did not fit in the memory, is read from the sound once the model is there. */
    const catchUp = (): void => {
      if (leaving || !ctx.db.writable) return
      const all = tapes.owed(), engine = speech()?.here?.(), next = all[0]
      if (readable()) for (const s of all) if (!held.has(s.noteId)) held.set(s.noteId, 'words')
      release()
      if (stuck || !engine || !next || r.busy() || again.running()) return
      const { noteId } = next, sounds = owedOf(noteId)
      try { again.start(noteId, { engine: 'local', ...engine }, { sounds, over: (how) => over(noteId, sounds, how) }) } catch (e) {
        ctx.log.error('kept sound is not read', e)
        if (!String((e as { code?: string }).code).startsWith('speech_')) over(noteId, sounds, 'failed')
      }
    }
    const over = (noteId: string, sounds: string[], how: How): void => { void caughtUp(noteId, sounds, how).catch((e: unknown) => { stuck = true; ctx.log.error('what was read from kept sound is not settled', e); release() }) }
    /** Read once: what could not be read stays in the note as sound, for the person to try another way. */
    const caughtUp = async (noteId: string, sounds: string[], how: How): Promise<void> => {
      if (how === 'later') { stuck = true; return release() }
      if (!ctx.use('notes').exists(noteId)) return void setImmediate(catchUp)
      if (!store.lines(noteId).length) store.noWordsIn(noteId, how === 'nothing' ? 'silence' : how === 'words' ? null : 'lost')
      else if (ctx.use('notes').get(noteId).status === 'idle') ctx.use('notes').update(noteId, { status: 'ready' })
      if (how === 'words' || how === 'nothing') await written(noteId, sounds); else { tapes.settleOwed(sounds); told() }
      release()
      setImmediate(catchUp)
    }
    resume = catchUp
    ctx.bus.on('speech.changed', () => {
      if (leaving) return
      stuck = false
      if (!readable()) r.giveUp()
      if (tapes.owed().length) { told(); catchUp() }
    })
    ctx.bus.on('note.restored', ({ id }) => { if (owedOf(id).length) { told(); setImmediate(catchUp) } })
    ctx.handle(againContract, {
      choices: ({ noteId, language }) => again.choices(noteId, language),
      state: ({ noteId }) => again.state(noteId),
      start: ({ noteId, ...choice }) => again.start(noteId, choice),
      cancel: ({ noteId }) => { again.cancel(noteId); tapes.settleOwed(owedOf(noteId)); told(); release(); setImmediate(catchUp) },
      compare: ({ noteId }) => again.compare(noteId),
      accept: ({ noteId }) => { again.accept(noteId); edited(noteId) },
      discard: ({ noteId }) => again.discard(noteId),
      undo: ({ noteId }) => { again.undo(noteId); edited(noteId) },
      forget: ({ noteId }) => again.forget(noteId),
      whereIs: ({ noteId, lineId }) => again.whereIs(noteId, lineId),
    })
    ctx.provide('again', { running: () => again.running() })
    ctx.handle(contract, {
      state: () => r.snapshot(),
      start: async ({ noteId }) => ({ noteId: await r.start(noteId) }),
      pause: () => r.pause(),
      resume: () => r.resume(),
      stop: () => r.stop('user'),
      finish: ({ noteId }) => r.finish(noteId),
      ended: ({ noteId }) => {
        const end = store.lastEnd(noteId), why = BY_ITSELF.find((x) => x === end?.reason)
        return end && why ? { at: end.at, why } : null
      },
      wordless: ({ noteId }) => (r.state().noteId === noteId || r.lingers(noteId) ? null : owedOf(noteId).length && !store.lines(noteId).length ? 'unread' : store.wordless(noteId)),
      transcript: ({ noteId }) => r.segments(noteId),
      removeLines: ({ noteId, ids }) => {
        // what waits to be read may say the same: that is marked line by line, as when only some are deleted
        const lines = store.lines(noteId).filter((l) => !ids || ids.includes(l.id)), gone = again.removing(noteId, lines, !ids && !owedOf(noteId).length, () => r.remove(noteId, ids))
        edited(gone.removed ? noteId : null)
        return gone
      },
      undoRemove: ({ undo }) => { const noteId = r.undoRemove(undo); again.broughtBack(undo); edited(noteId) },
      sound: ({ noteId }) => tapes.list(noteId),
      removeSound: async ({ noteId, ids }) => {
        // what is being recorded goes too, and is not kept from then on; the words go on
        const { keeping, noteId: now } = r.snapshot()
        if (keeping && now === noteId && (!ids || ids.includes(keeping))) r.letGoOfSound(keeping, false)
        again.cancel(noteId)
        await tapes.remove(noteId, ids)
        setImmediate(catchUp)
      },
      showHidden: ({ noteId, ids }) => edited(r.reveal(noteId, ids) ? noteId : null),
      knownNames: ({ noteId, source }) => store.knownNames(noteId, source),
      nameVoice: ({ noteId, ids, name, everywhere }) => edited(r.name(noteId, ids, name, everywhere) ? noteId : null),
    })

    // ---- checking the devices, outside a recording
    let test: { close(): Promise<void>; ended(code: string | null): void } | null = null
    let trying: { cancel: AbortController; over: Promise<unknown> } | null = null
    const endTest = async (code: string | null = null): Promise<void> => {
      trying?.cancel.abort()
      await trying?.over
      const t = test
      test = null
      await t?.close()
      t?.ended(code)
    }
    const borrow: SoundService['borrow'] = async (on, taken, signal) => {
      if (r.state().state !== 'idle') throw new AppError('capture_busy', 'The microphone is being used by a recording.')
      const before = endTest(), cancel = new AbortController(), cancelled = () => new AppError('capture_cancelled', 'The sound was given back before it opened.')
      signal?.addEventListener('abort', () => cancel.abort(), { once: true })
      if (signal?.aborted) cancel.abort()
      const work = (async () => {
        await before
        if (cancel.signal.aborted) throw cancelled()
        const open = await source.open({ ...on, ended: (code) => { on.ended(code); void endTest(code) } }, cancel.signal).catch((e: unknown) => { throw cancel.signal.aborted ? cancelled() : e })
        if (cancel.signal.aborted) { await open.close(); throw cancelled() }
        return open
      })()
      // known from the first moment, so that it can be ended before anything is open
      const attempt = trying = { cancel, over: work.catch(() => undefined) }
      const open = await work.finally(() => { if (trying === attempt) trying = null })
      const mine = test = { close: () => open.close(), ended: taken }
      return { close: async () => { if (test === mine) { test = null; await mine.close() } } }
    }
    ctx.provide('sound', { borrow })
    const startTest = async (): Promise<CaptureResult> => {
      const peak = { mic: 0, system: 0 }
      let told = 0
      // never left listening by mistake
      const timer = setTimeout(() => void endTest(), 60_000)
      const over = (code: string | null = null): void => { clearTimeout(timer); ctx.broadcast(captureContract, 'testEnded', { code }) }
      const now: CaptureResult = { mic: null, system: null }
      try {
        await borrow({
          problem: (side, code) => {
            now[side] = (code?.slice(side.length + 1) ?? null) as CaptureResult['mic']
            ctx.broadcast(captureContract, 'testFaults', { ...now })
          },
          ended: () => undefined,
          frame: ({ side, pcm }) => {
            peak[side] = Math.max(peak[side], loudness(pcm))
            if (Date.now() - told < 100) return
            told = Date.now()
            ctx.broadcast(captureContract, 'testLevels', { ...peak })
            peak.mic = peak.system = 0
          },
        }, over)
      } catch (e) {
        clearTimeout(timer)
        if ((e as { code?: string }).code !== 'capture_cancelled') throw e
        over()
        return { mic: null, system: null }
      }
      return ctx.fake ? now : real.result
    }
    /** the sound window's own calls */
    const own = (senderId: number): void => { if (!real.owns(senderId)) throw new AppError('forbidden', 'not allowed') }
    ctx.handle(captureContract, {
      microphones: () => ctx.fake ? [{ id: 'default', label: 'Microfone de teste' }, { id: 'headset', label: 'Fone de teste' }] : ctx.settings.get('recording.enabled') ? real.microphones() : [],
      test: async ({ on }) => { if (on) return startTest(); await endTest(); return { mic: null, system: null } },
      openPrivacySettings: () => process.platform === 'linux' ? openSoundSettings() : shell.openExternal(mac ? paneLink('microphone', mac) : 'ms-settings:privacy-microphone'),
      openSoundSettings: async () => { if (mac) await shell.openExternal(paneLink('sound', mac)) },
      frames: (f, { senderId }) => { own(senderId); real.frames(f) },
      fault: ({ side, fault }, { senderId }) => { own(senderId); real.fault(side, fault) },
      gaveUp: (_i, { senderId }) => { own(senderId); real.gaveUp() },
      reopen: ({ side }, { senderId }) => { own(senderId); return real.reopen(side) },
      stuck: (_i, { senderId }) => { own(senderId); real.stuck() },
    })
    ctx.bus.on('setting.changed', async ({ key, value }) => {
      if (['recording.microphone', 'recording.microphoneName', 'recording.systemSound', 'recording.echoCancellation'].includes(key)) return real.change()
      // what the person says now counts from now, also in the middle of a recording
      if (key === 'recording.keepSound') return value !== true && coming() ? r.keepSound(true, true) : r.keepSound(value === true)
      if (key !== 'recording.enabled' || value || ctx.fake) return
      await endTest()
      await r.stop('user')
      real.dispose()
    })
    // devices do not survive sleep, and a conversation does not go on in a closed computer
    asleep = () => { void endTest(); void r.stop('sleep') }
    powerMonitor?.on('suspend', asleep)
    // nobody listens in front of a locked screen, and whoever is there must not hear it: the app's own lock, or that of the computer
    hush = () => ctx.broadcast(contract, 'stopPlaying', null)
    powerMonitor?.on('lock-screen', hush)
    powerMonitor?.on('suspend', hush)
    ctx.bus.on('privacy.lockChanged', ({ locked }) => { if (locked) hush?.() })
    ctx.bus.on('note.updated', ({ id, fields }) => { if (fields.includes('transcript')) again.emptied(id) })
    ctx.bus.on('note.deleted', ({ id }) => tapes.forget(id))
    ctx.bus.on('note.trashed', ({ id }) => { again.cancel(id); if (r.state().noteId === id) return r.stop('trashed'); r.refresh() })
    ctx.bus.on('library.restored', () => { held.clear(); stuck = false; again.restored(); r.recover(); told(); setImmediate(catchUp) })
  },
  // the other modules start in the same moment, and only then is it known whether a model is on its way
  start() { recorder?.recover(); setImmediate(() => resume?.()) },
  busy(ctx) {
    const r = ctx.use('recording')
    return r.state().state !== 'idle' ? 'recording_active' : r.busy() ? 'recording_words' : null
  },
  async stop() { rereading?.cancel(); if (asleep) powerMonitor?.off('suspend', asleep); if (hush) { powerMonitor?.off('lock-screen', hush); powerMonitor?.off('suspend', hush) } await recorder?.leave(); electron?.dispose() },
})
