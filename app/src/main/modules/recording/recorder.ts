import { AppError } from '@shared/contract'
import type { Levels, RecordingSnapshot } from '@shared/contracts/recording'
import type { Id, NoteStatus, Segment, Note } from '@shared/types'
import type { Bus } from '../../core/bus'
import { newId } from '../../core/db'
import type { Logger } from '../../core/log'
import type { RecordingService } from '../../services'
import { loudness } from './level'
import { RATE, type AudioSource, type Heard, type Recogniser, type RecogniserStream, type Side } from './ports'
import type { RecordingStore, SavedLine } from './store'
import { isSample } from '../notes/sample'

/** The part of the notes service the recorder uses. */
export interface NotesPort {
  get(id: Id): { status: NoteStatus; startedAt: number | null; trashedAt: number | null } & Pick<Note, 'source' | 'meta'>
  create(): { id: Id }
  trash(ids: Id[]): void
  destroy(ids: Id[]): void
  exists(id: Id): boolean
  update(id: Id, patch: { status?: NoteStatus; startedAt?: number; endedAt?: number | null }): void
}
export interface RecorderDeps {
  store: RecordingStore; bus: Bus; log: Logger
  notes(): NotesPort
  /** what may be kept of a line: the person can have personal data left out of new recordings */
  clean?(text: string): string
  source(): AudioSource
  recogniser(): Recogniser
  /** what to call a voice that has no name yet */
  person(n: number): string
  /** keeps the sound itself, when the person wants that; null when not */
  keep?(noteId: Id, startMs: number): Kept | null
  /** the speech model is still on its way: what is said waits for it, however long that takes */
  awaited?(): boolean
  /** there is a model that reads what waited for one */
  able?(): boolean
  /** notes whose words are still to be read from their sound */
  unread?(): Id[]
  /** all these files are finished and kept until their words are written */
  owed?(noteId: Id, sounds: Id[]): boolean
  /** more words of this note are to be read from its sound: whoever says so tells the others when they are there, and not the recorder */
  hold?(noteId: Id, reason: string): boolean
  /** words of a file still go into this note, and would mix with those of a recording */
  importing?(noteId: Id): boolean
  /** ask after this long without words or sound, and stop after as long again without an answer; 0 never does */
  silenceMs?(): number
  tell: { changed(s: RecordingSnapshot): void; levels(l: Levels): void; line(s: Segment): void; removed(noteId: Id, ids: Id[]): void; /** more was heard of a line that was taken out */ droppedOn(s: Segment): void; /** personal data left these lines, and what it returns brings it back */ amended(noteId: Id, lines: Segment[], change: (text: string) => string): () => void; restored(noteId: Id): void; lost(noteId: Id): void; /** the sound ended for good, and the recording with it */ ended(noteId: Id, code: string): void; /** every word of this sound is written down */ whole?(noteId: Id, sounds: Id[]): void }
  limits?: Partial<typeof LIMITS>
}
export interface Kept { id: Id; /** where the file begins in the recorded time of the note */ startMs: number; tape: { write(pcm: Int16Array, atMs: number): void }; finish(): Promise<void>; discard(): Promise<void> }
/** Devices and speech engines may never answer. Nothing here waits for them without end. */
const LIMITS = {
  openMs: 60_000, closeMs: 5000, /* a side gone this long is told: a swapped headset is back before */ lostMs: 5000,
  /** the last words on a pause or stop */ flushMs: 20_000,
  /** words that come after that are still added to the finished note */ lateMs: 10 * 60_000,
  /** the whole stop when the person quits; the app itself waits 12 s */ quitMs: 8000,
  /** the same when the app is ended from outside, as Windows does not wait long */ leaveMs: 3000,
}
/** Where a problem comes from; the first of these that has one is shown. */
const SLOTS = ['saving', 'mic', 'system', 'words', 'feeding'] as const
type Slot = (typeof SLOTS)[number]

/** Text that comes late, only once the model is there, or with a gap, says nothing about the sound: that is there. */
const deafens = (code: string): boolean => code !== 'speech_behind' && code !== 'speech_coming' && code !== 'speech_skipped'

interface Live {
  noteId: Id; sessionId: Id | null; startedAt: number
  /** voices belong to one recording: in the next, the same number can be somebody else */
  key: Id
  /** the number each voice goes by in the note, by its side and what the recogniser calls it there */
  voices: Map<string, number>
  /** position of this session in the note, and of the open stretch in the note */
  offsetMs: number; baseMs: number
  /** how far each side got, in the note's recorded time */
  reached: Record<Side, number>
  /** when something was last said or loud, in the note's recorded time */
  aliveMs: number
  /** until when something was wrong: silence says nothing about the conversation then */
  deafMs: number
  /** until when silence could not end the recording: something was wrong, or a call was going on */
  heldMs: number
  /** the question that is open: `ends` stops the recording when nobody answers, `still` only comes back */
  asked: 'ends' | 'still' | null
  /** when it was last asked, in the note's recorded time */
  askedMs: number
  /** the person answered it: silence means nothing any more in this recording */
  goOn: boolean
  /** something was wrong since the last sound, so the time until the next one says nothing */
  deaf: boolean
  stream: { close(): Promise<void> } | null
  ears: RecogniserStream | null
  kept: Kept | null
  /** all its sound files */
  sounds: Id[]
  /** some words are not written down, and may still be found in the sound */
  missing: boolean
  /** it began before there was a model, so its words wait for one */
  waits: boolean
  /** a part of its sound is in no file */
  partly: boolean
  /** sound files that ended before the recording and are still being closed */
  closing: Promise<void>[]
  /** lines whose words may still change, by the recogniser's key */
  ids: Map<string, Id>
  /** lines already announced as finished, and whether they are hidden */
  finals: Map<Id, boolean>
  /** lines the person took out, with what was heard of them since */
  dropped: Map<Id, Segment | null>
  /** lines the person brought back: they are not hidden again */
  revealed: Set<Id>
  /** lines the disk refused, to be tried again */
  unsaved: Map<Id, Segment>
  /** the recording ended; only late words come now */
  over: boolean
  /** the engine was let go of: what it says after that is not written down */
  hushed: boolean
  /** the person knows that some words are gone */
  lost: boolean
  /** how many times the engine wrote something */
  words: number
  /** it wrote real words, whatever became of them */
  spoke?: true
}
export const UNDO_MS = 60_000
const LEVEL_MS = 120
/** a voice near the microphone or coming out of the computer; a quiet room stays well below */
const VOICE = 0.55
const BEAT_MS = 5_000
/** a clock that nobody can set back */
const now = (): number => performance.now()

class Late extends Error {}
/** Waits no longer than `ms`. What still arrives after that, or after `signal`, is handed to `late` so it can be let go. */
function within<T>(work: Promise<T>, ms: number, signal?: AbortSignal, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((done, fail) => {
    let open = true
    const leave = (): void => { open = false; clearTimeout(timer); signal?.removeEventListener('abort', gone) }
    const gone = (): void => { leave(); fail(new Late('cancelled')) }
    const timer = setTimeout(() => { leave(); fail(new Late('no answer')) }, ms)
    signal?.addEventListener('abort', gone, { once: true })
    if (signal?.aborted) gone()
    work.then((v) => { if (open) { leave(); done(v) } else late?.(v) }, (e: Error) => { if (open) { leave(); fail(e) } })
  })
}

/**
 * One recording at a time. Every order goes through a queue, so a fast double click or a stop during start cannot leave it half open.
 * Time in a transcript is recorded time: a pause takes no room.
 */
export class Recorder implements RecordingService {
  private phase: RecordingSnapshot['state'] = 'idle'
  private live: Live | null = null
  private lingering = new Set<Live>()
  private starting: Id | null = null
  private opening: AbortController | null = null
  private problems = new Map<Slot, string>()
  private queue: Promise<unknown> = Promise.resolve()
  private undo = new Map<string, SavedLine[]>()
  private peak: Record<Side, number> = { mic: 0, system: 0 }
  private toldLevels = 0
  private beatAt = 0
  private limits: typeof LIMITS
  private losses = new Map<'mic' | 'system', NodeJS.Timeout>()
  private usual: typeof LIMITS
  /** the app is closing: nothing starts any more, and the last words have to come fast */
  private leaving = false
  private gone = false
  /** cuts short what is being waited for when the app closes */
  private hurry = new AbortController()
  private goesOn: () => boolean = () => false
  /** ends the waiting for a model that is not coming any more */
  private given = new AbortController()

  constructor(private d: RecorderDeps) { this.limits = this.usual = { ...LIMITS, ...d.limits } }

  // ---- what others may ask
  state() { return { state: this.phase, noteId: this.live?.noteId ?? this.starting, startedAt: this.live?.startedAt ?? null } }
  /** its recording is over, but words are still being written */
  lingers(noteId: Id): boolean { return [...this.lingering].some((l) => l.noteId === noteId) }
  /** recording, or the engine still has words of an ended recording to write down */
  busy(): boolean { return this.phase !== 'idle' || this.lingering.size > 0 }
  snapshot(): RecordingSnapshot {
    const slot = SLOTS.find((s) => this.problems.has(s))
    return {
      ...this.state(), elapsedMs: this.live ? this.reached(this.live) : 0, keeping: this.live?.kept?.id ?? null, interrupted: this.d.store.unsettled().map((s) => s.noteId),
      writing: [...new Set([...[...this.lingering].map((l) => l.noteId), ...(this.d.unread?.() ?? [])])],
      problem: slot ? { code: this.problems.get(slot)!, source: slot === 'mic' || slot === 'system' ? slot : null } : null,
    }
  }
  segments(noteId: Id): Segment[] { return this.d.store.lines(noteId) }
  quietMs(): number | null { return this.live && this.phase === 'recording' && !this.unheard() ? Math.max(0, this.reached(this.live) - Math.max(this.live.aliveMs, this.live.deafMs)) : null }
  /** Something keeps what is said from being heard. */
  private unheard(): boolean { return [...this.problems.values()].some(deafens) }
  /** No model is there, nor on its way: what waits for one is left to its sound, and nothing more is held in the memory. */
  giveUp(): void { this.given.abort(); this.given = new AbortController() }
  holdWhile(goesOn: () => boolean): void { this.goesOn = goesOn }
  goOn(): void { if (this.live) { this.live.goOn = true; this.ask(this.live, null) } }

  // ---- orders
  /** Resolves to the note that takes the recording: a new one when the sample was asked for. */
  start(asked: Id): Promise<Id> {
    return this.order(async () => {
      if (this.leaving) return asked
      if (this.live) {
        if (this.live.noteId !== asked) throw new AppError('recording_busy', 'Another note is being recorded.')
        if (this.phase === 'paused') await this.listen()
        return asked
      }
      // the sample is an invented meeting: a real one never goes into it
      const instead = isSample(this.usable(asked))
      const noteId = instead ? this.d.notes().create().id : asked
      if (this.d.importing?.(noteId)) throw new AppError('note_importing', 'A file is being written down in this note.')
      const opening = this.opening = new AbortController()
      this.starting = noteId
      this.problems.clear()
      this.become('starting')
      let live: Live | null = null
      try {
        const offsetMs = this.d.store.length(noteId)
        const l: Live = live = { noteId, sessionId: null, startedAt: Date.now(), key: newId(), voices: new Map(), offsetMs, baseMs: offsetMs, aliveMs: offsetMs, deafMs: offsetMs, heldMs: offsetMs, asked: null, askedMs: -Infinity, goOn: false, deaf: false, reached: { mic: offsetMs, system: offsetMs }, stream: null, ears: null, kept: null, sounds: [], missing: false, waits: this.awaited(), partly: false, closing: [], ids: new Map(), finals: new Map(), dropped: new Map(), revealed: new Set(), unsaved: new Map(), over: false, hushed: false, lost: false, words: 0 }
        this.live = l
        l.ears = await this.opened('speech_failed', this.d.recogniser().open({ heard: (h) => this.heard(l, h), problem: (code) => { if (code === 'speech_full' || code === 'speech_skipped') l.missing = true; if (!l.over) this.trouble('words', code) } }), opening.signal)
        // the words matter more than the sound
        this.keepSound(true)
        l.stream = await this.openSource(l, opening.signal)
        // the note may have gone while the devices were opening
        const note = this.usable(noteId)
        l.sessionId = this.d.store.begin(noteId, offsetMs)
        this.d.notes().update(noteId, { status: 'recording', endedAt: null, ...(note.startedAt ? {} : { startedAt: l.startedAt }) })
      } catch (e) {
        if (live) await this.abandon(live)
        this.live = this.starting = this.opening = null
        this.problems.clear()
        this.become('idle')
        // nothing was recorded, so the note made for it does not stay behind
        if (instead) { this.d.notes().trash([noteId]); this.d.notes().destroy([noteId]) }
        this.unlessCancelled(opening.signal, e)
        return asked
      }
      this.starting = this.opening = null
      this.beatAt = now()
      this.become('recording')
      this.d.bus.emit('recording.started', { noteId })
      return noteId
    })
  }
  pause(): Promise<void> {
    return this.order(async () => {
      if (!this.live || this.phase !== 'recording') return
      const live = this.live
      this.ask(live, null)
      await this.quiet(live)
      // from here nobody is heard any more, and that is what the person has to see; the last words still come
      this.beat(live)
      this.mark(live.noteId, { status: 'paused' })
      this.become('paused')
      this.d.bus.emit('recording.paused', { noteId: live.noteId })
      await this.flush(live)
      this.settle(live)
    })
  }
  resume(): Promise<void> { return this.order(async () => { if (this.live && this.phase === 'paused' && !this.leaving) await this.listen() }) }

  stop(reason: string): Promise<void> {
    this.opening?.abort()
    if (reason === 'quit') this.rush(this.usual.quitMs)
    const stopped = this.order(async () => {
      const live = this.live
      // somebody spoke, answered or paused before its turn came
      if (!live || (reason === 'silence' && live.asked !== 'ends')) return
      this.ask(live, null)
      this.become('stopping')
      this.mark(live.noteId, { status: 'processing' })
      const { late } = await this.close(live, reason, true)
      this.finished(live.noteId, reason, late)
      void late.then(() => { if (!live.missing) this.d.tell.whole?.(live.noteId, live.sounds) })
    })
    // in case the app stays after all
    return reason === 'quit' ? stopped.finally(() => this.calm()) : stopped
  }
  /** The app is closing: keep everything and let the person decide next time. */
  leave(): Promise<void> {
    this.opening?.abort()
    this.gone = true
    this.rush(this.usual.leaveMs)
    return this.order(async () => {
      const live = this.live
      if (!live) return
      await this.close(live, 'quit', false)
      this.mark(live.noteId, { status: 'paused' })
    })
  }
  /** Run at start and after a restore: a recording cut short by a crash, or caught by a backup, keeps its words and waits to be continued or finished. */
  recover(): void {
    for (const noteId of new Set(this.d.store.recover())) {
      for (const line of this.d.store.settleLines(noteId)) if (!line.hidden) this.d.bus.emit('segment.final', line)
      this.mark(noteId, { status: 'paused' })
      this.d.log.warn('recording was interrupted', { noteId })
    }
  }
  /** Begins or ends keeping the sound of the recording in progress, from this moment on. `anew`: in another file, without a gap. */
  keepSound(on: boolean, anew = false): void {
    const live = this.live
    if (!live || this.leaving || this.phase === 'stopping' || (on === !!live.kept && !anew)) return
    if (live.kept) live.closing.push(this.store(live, true))
    if (on) try { live.kept = this.d.keep?.(live.noteId, this.reached(live)) ?? null; if (live.kept) live.sounds.push(live.kept.id) } catch (e) { this.d.log.error('the sound is not kept', e) }
    if (!live.kept) live.partly = true
    if (on !== !live.kept) this.tell()
  }
  /** The file is being deleted, or cannot go on: nothing more is written to it. */
  letGoOfSound(id: Id, finish: boolean): void {
    const live = this.live
    if (live?.kept?.id !== id) return
    live.partly = true
    if (finish) live.closing.push(this.store(live, true)); else live.kept = null
    this.tell()
  }
  /** Something about the notes changed that the snapshot shows. */
  refresh(): void { this.tell() }
  finish(noteId: Id): Promise<void> {
    return this.order(async () => {
      if (this.live?.noteId === noteId || !this.d.store.settle(noteId)) return
      this.finished(noteId, 'interrupted')
      this.tell()
    })
  }

  // ---- lines
  remove(noteId: Id, ids?: Id[]): { removed: number; undo: string } {
    const gone = this.d.store.remove(noteId, ids)
    for (const live of this.lives(noteId)) for (const s of gone) { live.dropped.set(s.id, null); live.unsaved.delete(s.id) }
    const undo = newId()
    this.undo.set(undo, gone)
    setTimeout(() => this.undo.delete(undo), UNDO_MS).unref()
    this.d.tell.removed(noteId, gone.map((s) => s.id))
    this.d.bus.emit('note.updated', { id: noteId, fields: ['transcript'] })
    return { removed: gone.length, undo }
  }
  undoable(): ReadonlySet<Id> { return new Set([...this.undo.values()].flat().map((s) => s.id)) }
  amend(noteId: Id, change: (text: string) => string, ids: Id[] = []): () => void {
    const before = [...this.undo.values()].flat().filter((s) => s.noteId === noteId).map((s) => [s, s.text] as const), changed = new Set(ids)
    const back = this.d.tell.amended(noteId, [...this.d.store.lines(noteId).filter((l) => changed.has(l.id)), ...before.filter(([, text]) => change(text) !== text).map(([s]) => s)], change)
    for (const [s, text] of before) s.text = change(text)
    // something else may have been taken out of a line since: that stays out
    return () => { back(); for (const [s, text] of before) if (s.text === change(text)) s.text = text }
  }
  /** The note whose lines are back, or null when it is too late. */
  undoRemove(token: string): Id | null {
    const lines = this.undo.get(token)
    this.undo.delete(token)
    const noteId = lines?.[0]?.noteId
    if (!lines || !noteId || !this.d.notes().exists(noteId)) return null
    const lives = this.lives(noteId)
    for (const s of lines) {
      // a sentence still being said goes on from here
      const growing = lives.some((l) => [...l.ids.values()].includes(s.id) && !l.finals.has(s.id))
      // it may have been said to its end meanwhile
      const newest = lives.map((l) => l.dropped.get(s.id)).find((x) => !!x)
      for (const l of lives) l.dropped.delete(s.id)
      const now = { ...s, ...(newest ? { text: newest.text, startMs: newest.startMs, endMs: newest.endMs, voice: newest.voice, hidden: newest.hidden } : {}) }
      // the voice may have got another name meanwhile
      const speaker = s.named || !now.voice ? s.speaker : this.d.store.nameOf(noteId, s.source, now.voice, s.id) ?? this.label(now.voice)
      const line = { ...now, speaker, final: !growing }
      this.d.store.save(line)
      if (newest && !growing) for (const l of lives) this.announce(l, line)
    }
    this.d.tell.restored(noteId)
    this.d.bus.emit('note.updated', { id: noteId, fields: ['transcript'] })
    return noteId
  }

  /** Says who said these lines. `everywhere` means all that this voice says in the note, also what is still to come. */
  name(noteId: Id, ids: Id[], name: string | null, everywhere: boolean): boolean {
    if (!this.d.store.name(noteId, ids, name, everywhere, (v) => this.label(v))) return false
    this.d.tell.restored(noteId)
    this.d.bus.emit('note.updated', { id: noteId, fields: ['transcript', 'speakers'] })
    return true
  }
  /** Brings back what was hidden for repeating the other side: these lines, or all. */
  reveal(noteId: Id, ids?: Id[]): boolean {
    const back = this.d.store.reveal(noteId, ids)
    for (const live of this.lives(noteId)) for (const id of back) { live.revealed.add(id); if (live.finals.has(id)) live.finals.set(id, false) }
    if (!back.length) return false
    this.d.tell.restored(noteId)
    this.d.bus.emit('note.updated', { id: noteId, fields: ['transcript', 'hidden'] })
    return true
  }

  // ---- internals
  /** From now on everything together has `ms`, also what was already being waited for. */
  private rush(ms: number): void {
    const { hurry } = this
    this.leaving = true
    this.limits = { ...this.usual, closeMs: Math.min(this.usual.closeMs, ms / 3), lateMs: 0 }
    setTimeout(() => hurry.abort(), ms).unref()
    // what is known is safe before anything is waited for
    if (this.live) { this.settle(this.live); this.beat(this.live) }
  }
  private calm(): void {
    if (this.gone) return
    this.leaving = false
    this.limits = this.usual
    this.hurry = new AbortController()
  }
  private order<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run)
    this.queue = next.catch(() => undefined)
    return next
  }
  private become(phase: RecordingSnapshot['state']): void { this.phase = phase; this.tell() }
  private tell(): void { this.d.tell.changed(this.snapshot()) }
  private reached(live: Live): number { return Math.round(Math.max(live.reached.mic, live.reached.system)) }
  private lives(noteId: Id): Live[] { return [...(this.live ? [this.live] : []), ...this.lingering].filter((l) => l.noteId === noteId) }
  private usable(noteId: Id) {
    const note = this.d.notes().get(noteId)
    if (note.trashedAt) throw new AppError('note_in_trash', 'This note is in the trash.')
    return note
  }
  /** Something that opens in time, or an error to show. One that opens too late is closed at once. */
  private async opened<T extends { close(): Promise<void> }>(code: string, work: Promise<T>, signal: AbortSignal): Promise<T> {
    try { return await within(work, this.limits.openMs, signal, (v) => { v.close().catch((e: unknown) => this.d.log.error('late one did not close', e)) }) } catch (e) {
      if (e instanceof Late) throw new AppError(code, `No answer in time: ${code}`)
      throw e
    }
  }

  /** A start that the person cancelled did not fail; one that the sound itself ended did. */
  private unlessCancelled(signal: AbortSignal, e: unknown): void {
    if (signal.reason instanceof AppError) throw signal.reason
    if (!signal.aborted) throw e
  }

  private async listen(): Promise<void> {
    const live = this.live!, opening = this.opening = new AbortController()
    for (const s of ['mic', 'system', 'feeding'] as const) this.problems.delete(s)
    live.aliveMs = live.deafMs = live.heldMs = live.baseMs = this.reached(live)
    live.lost = false
    this.become('starting')
    try { live.stream = await this.openSource(live, opening.signal) } catch (e) {
      this.become('paused')
      return this.unlessCancelled(opening.signal, e)
    } finally { this.opening = null }
    this.mark(live.noteId, { status: 'recording' })
    this.beatAt = now()
    this.become('recording')
    this.d.bus.emit('recording.started', { noteId: live.noteId })
  }
  private openSource(live: Live, signal: AbortSignal) {
    // one that is no longer wanted has no say; while it closes it still hands over the last sound, but its troubles no longer matter
    let wanted = true, closing = false
    const work = this.d.source().open({
      problem: (side, code) => { if (wanted && !closing && this.live === live) this.trouble(side, code) },
      ended: (code) => {
        if (!wanted || closing || this.live !== live) return
        closing = true
        this.d.log.error('the sound ended', { code })
        if (this.opening?.signal === signal) return this.opening.abort(new AppError(code, 'The sound ended while it was opening.'))
        void this.stop('error').then(() => this.d.tell.ended(live.noteId, code))
      },
      frame: ({ side, pcm, atMs }) => {
        if (!wanted || this.live !== live) return
        const startMs = live.baseMs + atMs
        live.reached[side] = Math.max(live.reached[side], startMs + pcm.length * 1000 / RATE)
        // whatever happens to the file, the words go on
        try { live.kept?.tape.write(pcm, startMs - live.kept.startMs) } catch (e) { this.d.log.error('the sound is no longer kept', e); if (live.kept) this.letGoOfSound(live.kept.id, true) }
        try { live.ears!.push(side, pcm, startMs); this.trouble('feeding', null) } catch (e) { if (!this.problems.has('feeding')) this.d.log.error('sound was not taken', e); this.trouble('feeding', 'speech_failed') }
        this.level(live, side, pcm)
      },
    }, signal)
    const quiet = () => { wanted = false }
    return this.opened('mic_lost', work, signal).then((s) => ({ close: async () => { closing = true; try { await within(s.close(), this.limits.closeMs, this.hurry.signal) } finally { quiet() } } }), (e: unknown) => { quiet(); throw e })
  }
  private level(live: Live, side: Side, pcm: Int16Array): void {
    const loud = loudness(pcm), reached = this.reached(live)
    this.peak[side] = Math.max(this.peak[side], loud)
    const at = now()
    if (loud >= VOICE) live.aliveMs = reached
    const unheard = this.unheard()
    if (unheard || live.deaf) { live.deafMs = reached; live.deaf = false }
    const held = unheard || this.goesOn()
    if (held) live.heldMs = reached
    this.still(live, reached, held)
    if (at - this.toldLevels >= LEVEL_MS) {
      this.toldLevels = at
      this.d.tell.levels({ ...this.peak, elapsedMs: this.reached(live) })
      this.peak = { mic: 0, system: 0 }
    }
    if (live.sessionId && at - this.beatAt >= BEAT_MS) { this.beatAt = at; this.beat(live) }
  }
  /**
   * Nobody speaks: asks, and stops only after as long again without an answer. A longer recording is harmless, a lost one is not.
   * While something is wrong or a call goes on (`held`) the silence proves nothing: then it never stops, and asks again after as long.
   */
  private still(live: Live, reached: number, held: boolean): void {
    if (live.goOn || this.phase !== 'recording') return
    const limit = this.d.silenceMs?.() ?? 0
    if (!limit || reached - live.aliveMs < limit) return this.ask(live, null)
    const again = reached - live.askedMs >= limit
    if (reached - Math.max(live.aliveMs, live.deafMs, live.heldMs) >= limit) {
      if (live.asked !== 'ends') this.ask(live, 'ends')
      else if (again) { live.askedMs = reached; void this.stop('silence') }
      return
    }
    if (live.asked === 'ends') this.ask(live, null)
    if (held && again) this.ask(live, 'still')
  }
  private ask(live: Live, asked: Live['asked']): void {
    if (!asked && !live.asked) return
    live.asked = asked
    if (asked) live.askedMs = this.reached(live)
    this.d.bus.emit('recording.silent', { noteId: live.noteId, asking: asked !== null, ends: asked === 'ends' })
  }
  /** Notes how far the recording got, and tries again what the disk refused. */
  private beat(live: Live): void {
    try { if (live.sessionId) this.d.store.beat(live.sessionId, this.reached(live) - live.offsetMs) } catch (e) { this.d.log.error('progress not saved', e); this.trouble('saving', 'not_saved'); return }
    for (const line of [...live.unsaved.values()]) if (!this.save(live, line)) return
    this.trouble('saving', null)
  }

  private heard(live: Live, h: Heard): void {
    if (live.hushed) return
    live.words++
    const id = live.ids.get(h.key) ?? newId(), done = live.finals.has(id), text = this.d.clean?.(h.text.trim()) ?? h.text.trim()
    live.ids.set(h.key, id)
    if (h.final) live.ids.delete(h.key)
    // once the recording is over nobody finishes what is left open, so whole words are saved as finished; the last version replaces them
    const final = h.final || (live.over && !!h.whole)
    // a finished line only changes for its last version
    if ((done || live.over) && !final) return
    if (live.over && !this.d.notes().exists(live.noteId)) return
    if (live.dropped.has(id) && !text) return
    if (!text) {
      // a guess that came to nothing
      live.unsaved.delete(id)
      if (this.d.store.remove(live.noteId, [id]).length) { this.d.tell.removed(live.noteId, [id]); if (done) this.changed(live) }
      return
    }
    live.spoke = true
    const line: Segment = {
      id, noteId: live.noteId, source: h.side, speakerId: h.speakerId ?? null, ...this.voice(live, id, h),
      startMs: Math.round(h.startMs), endMs: Math.round(h.endMs), text, final, redacted: false, hidden: !!h.hidden && !live.revealed.has(id),
    }
    live.aliveMs = Math.max(live.aliveMs, line.endMs)
    // kept aside, in case the person wants it back
    if (live.dropped.has(id)) { live.dropped.set(id, line); this.d.tell.droppedOn(line); return }
    this.d.tell.line(line)
    if (!this.save(live, line)) return
    if (live.over || done) this.changed(live)
    // words after all, in a note that seemed to have none
    if (live.over && this.d.notes().get(live.noteId).status === 'idle') this.mark(live.noteId, { status: 'ready' })
  }
  /** A voice only known by its number is called "Pessoa 2" until the person names it. */
  private voice(live: Live, id: Id, h: Heard): { voice: string; speaker: string | null } {
    const { noteId } = live, raw = h.speaker == null ? null : `${h.side}|${h.speaker}`
    // a name is never worth losing the words for
    const safe = <T>(ask: () => T, otherwise: T): T => { try { return ask() } catch { return otherwise } }
    if (raw !== null && !live.voices.has(raw)) live.voices.set(raw, Math.max(safe(() => this.d.store.voices(noteId), 0), ...this.lives(noteId).flatMap((l) => [...l.voices.values()])) + 1)
    const voice = raw === null ? `r:${live.key}` : `n:${live.voices.get(raw)!}:${live.key}`
    return { voice, speaker: safe(() => this.d.store.nameOf(noteId, h.side, voice, id), null) ?? this.label(voice) }
  }
  /** What a voice is called while nobody named it: `n:` has a number, `r:` is all of one side, `was:` what the line came with. */
  label(voice: string): string | null {
    const [kind, rest] = [voice.slice(0, voice.indexOf(':')), voice.slice(voice.indexOf(':') + 1)]
    return kind === 'n' ? this.d.person(parseInt(rest, 10)) : kind === 'was' ? rest || null : null
  }
  private changed(live: Live): void { this.d.bus.emit('note.updated', { id: live.noteId, fields: ['transcript'] }) }
  private save(live: Live, line: Segment): boolean {
    try { this.d.store.save(line) } catch (e) {
      if (!live.unsaved.size) this.d.log.error('line not saved', e)
      live.unsaved.set(line.id, line)
      if (!live.over) this.trouble('saving', 'not_saved')
      return false
    }
    live.unsaved.delete(line.id)
    if (line.final) this.announce(live, line)
    return true
  }
  /** Each finished line is announced once. */
  private announce(live: Live, line: Segment): void {
    const before = live.finals.get(line.id), hidden = !!line.hidden
    live.finals.set(line.id, hidden)
    // notes may have been written with a line that turns out to be an echo, or without one that is not
    if (before !== undefined && before !== hidden) this.d.bus.emit('note.updated', { id: live.noteId, fields: ['transcript', 'hidden'] })
    if (before !== undefined || hidden) return
    this.d.bus.emit('segment.final', line)
  }
  /** A side that stops arriving is announced on the bus once, if it is still missing a little later. A muted one is not lost. */
  private watchLoss(side: 'mic' | 'system', before: string | null, code: string | null): void {
    const lost = (c: string | null | undefined): boolean => !!c && !c.endsWith('_silent')
    if (lost(code) === lost(before)) return
    clearTimeout(this.losses.get(side))
    const live = this.live
    if (!lost(code) || !live) return
    this.losses.set(side, setTimeout(() => {
      // nothing is being missed while paused; resuming reports the side again if it is still gone
      if (this.live === live && !live.over && this.phase !== 'paused' && lost(this.problems.get(side))) this.d.bus.emit('recording.problem', { noteId: live.noteId, side })
    }, this.limits.lostMs).unref())
  }
  private trouble(slot: Slot, code: string | null): void {
    const before = this.problems.get(slot) ?? null
    if (before === code) return
    if (slot === 'mic' || slot === 'system') this.watchLoss(slot, before, code)
    if (code) { this.d.log.warn('recording problem', { slot, code }); this.problems.set(slot, code) } else this.problems.delete(slot)
    if (this.live && [before, code].some((c) => c && deafens(c))) this.live.deaf = true
    this.tell()
  }

  private async quiet(live: Live): Promise<void> {
    const stream = live.stream
    live.stream = null
    if (stream) await this.shut('sound', () => stream.close())
  }
  private async hush(live: Live): Promise<void> {
    const ears = live.ears
    live.ears = null
    if (ears) await this.shut('recogniser', () => ears.close())
    live.hushed = true
  }
  private async store(live: Live, keep: boolean): Promise<void> {
    const kept = live.kept
    live.kept = null
    if (kept) await this.shut('sound file', () => keep ? kept.finish() : kept.discard())
  }
  private async shut(what: string, close: () => Promise<void>): Promise<void> {
    try { await within(close(), this.limits.closeMs, this.hurry.signal) } catch (e) { this.d.log.error(`${what} did not close`, e) }
  }
  /** Lets go of a start that did not work out. */
  private async abandon(live: Live): Promise<void> {
    await this.quiet(live)
    await this.store(live, false)
    await this.hush(live)
    live.over = true
    try { this.d.store.settleLines(live.noteId); if (live.sessionId) this.d.store.end(live.sessionId, 0, 'failed', true) } catch (e) { this.d.log.error('failed start not closed', e) }
  }
  private lose(live: Live): void {
    live.missing = true
    if (live.lost) return
    live.lost = true
    this.d.tell.lost(live.noteId)
  }
  /** Writes down why there is no text, so that the note can say it: nobody spoke, or it could not be written. `done`: all was read. */
  private noWords(live: Live, done: boolean): void {
    const why = live.lost || !done ? 'lost' : 'silence'
    // words that the person took out themselves need no explanation
    if (!live.sessionId || (why === 'silence' && live.spoke)) return
    try { if (!this.d.store.lines(live.noteId).length) this.d.store.noWords(live.sessionId, why) } catch (e) { this.d.log.error('not written down why there are no words', e) }
  }
  /** Asks for the last words. False when they did not all come in time; `rest` settles when they do. */
  private async flush(live: Live): Promise<{ done: boolean; rest: Promise<void> }> {
    const rest = live.ears ? (async () => live.ears!.flush())() : Promise.resolve()
    // nothing comes before the model is there
    try { await within(rest, this.awaited() || this.stranded(live) ? 0 : this.limits.flushMs, this.hurry.signal); return { done: true, rest } } catch (e) {
      if (e instanceof Late) this.d.log.warn('last words are late'); else { this.d.log.error('last words were lost', e); this.lose(live) }
      return { done: !(e instanceof Late), rest }
    }
  }
  /** `late` settles when no more words will come from the engine. */
  private async close(live: Live, reason: string, settled: boolean): Promise<{ late: Promise<void> }> {
    let late = Promise.resolve()
    await this.quiet(live)
    // a disk that does not answer must not keep the last words waiting
    const stored = Promise.all([...live.closing, this.store(live, true)])
    const { done, rest } = await this.flush(live)
    this.settle(live)
    for (const line of [...live.unsaved.values()]) this.save(live, { ...line, final: true })
    try { if (live.sessionId) this.d.store.end(live.sessionId, this.reached(live) - live.offsetMs, reason, settled) } catch (e) { this.d.log.error('recording not closed', e) }
    // from here on nobody finishes a line, also while the file is being closed
    live.over = true
    await stored
    this.live = null
    this.problems.clear()
    if (live.unsaved.size) this.lose(live)
    if (!done && !this.limits.lateMs) live.missing = true
    if (done || !this.limits.lateMs) { this.noWords(live, done); await this.hush(live) }
    else late = this.linger(live, rest)
    this.become('idle')
    return { late }
  }
  private awaited(): boolean { return !!this.d.awaited?.() }
  /** It waited for a model that does not come. */
  private stranded(live: Live): boolean { return live.waits && !this.awaited() && !this.d.able?.() }
  /** The recording is over, but the engine still has words to write down. */
  private async linger(live: Live, rest: Promise<void>): Promise<void> {
    this.lingering.add(live)
    const stored = (): boolean => live.waits && !live.partly && !!this.d.owed?.(live.noteId, live.sounds)
    let left = false
    for (;;) {
      const before = live.words, { signal } = this.given
      try { await within(rest, this.stranded(live) && stored() ? 0 : this.limits.lateMs, signal) } catch (e) {
        const late = e instanceof Late && !this.leaving
        // a slow engine that still writes gets as long again
        if (late && !signal.aborted && live.words > before) continue
        // nobody knows when the model comes, and the sound is safe: it is read then
        if (late && stored()) { left = live.missing = true; break }
        if (late && (signal.aborted || this.awaited())) continue
        this.d.log.error('last words were lost', e)
        this.lose(live)
      }
      break
    }
    for (const line of [...live.unsaved.values()]) if (!this.d.notes().exists(live.noteId) || !this.save(live, line)) break
    if (live.unsaved.size && this.d.notes().exists(live.noteId)) this.lose(live)
    this.noWords(live, !left)
    await this.hush(live)
    this.lingering.delete(live)
    // the app may have closed meanwhile, and its database with it
    try { this.tell() } catch (e) { if (!this.leaving) this.d.log.warn('the end of the last words was not told', { why: String(e) }) }
  }
  private settle(live: Live): void {
    try { for (const line of this.d.store.settleLines(live.noteId)) { this.d.tell.line(line); this.announce(live, line) } } catch (e) { this.d.log.error('lines not finished', e); this.trouble('saving', 'not_saved') }
  }
  private finished(noteId: Id, reason: string, late = Promise.resolve()): void {
    this.mark(noteId, { status: this.d.store.lines(noteId).length ? 'ready' : 'idle', endedAt: Date.now() })
    this.d.bus.emit('recording.stopped', { noteId, reason })
    const settled = (): void => {
      // recorded again meanwhile: that recording settles the note
      if (this.lives(noteId).length || this.d.hold?.(noteId, reason)) return
      this.d.bus.emit('recording.settled', { noteId, reason })
    }
    void late.then(settled, settled)
  }
  /** The note may have been deleted meanwhile; the recording still has to end cleanly. */
  private mark(noteId: Id, patch: Parameters<NotesPort['update']>[1]): void {
    try { this.d.notes().update(noteId, patch) } catch (e) { this.d.log.warn('note not updated', { noteId, why: (e as { code?: string }).code }) }
  }
}
