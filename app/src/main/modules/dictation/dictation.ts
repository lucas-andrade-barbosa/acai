/** Dictation: the shortcut, the recording's way to text and the text's way into the program in front. No Electron here. */
import { z } from 'zod'
import { AppError } from '@shared/contract'
import {
  dictationContract, MAX_DICTATION_MS, MAX_REPLACEMENTS, MAX_TERMS, SAMPLE_RATE,
  type DictationMessage, type DictationMode, type DictationStatus, type DictationStyle, type DictationTarget, type MacAccess, type OverlayView, type Replacement,
} from '@shared/contracts/dictation'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import type { TranscribeService } from '../../services'
import { History, MIGRATIONS } from './history'
import type { Keyboard } from './keyboard'
import { paster, type ClipboardPort, type PasteProblem } from './paste'
import { applyReplacements, checkCleanup, cleanupMessages, vocabulary } from './text'

/** Everything that touches the computer, so the module can run in tests and demos without touching anything. */
export interface DictationPorts {
  platform: string
  keyboard: Keyboard
  clipboard: ClipboardPort
  overlay: {
    /** makes the small window ahead of time, hidden, so the first words are not lost while it loads */
    prepare(): void
    /** shows it without taking the focus from the program being dictated into */
    show(): void
    hide(): void
    close(): void
  }
  /** the computer's lock screen came up, or it is going to sleep */
  onAway(fn: () => void): void
  /** the lock screen is gone again */
  onBack(fn: () => void): void
  /** takes Esc from every program while a dictation runs; null gives it back */
  escape(run: (() => void) | null): void
  /** only on macOS, which asks the person about the microphone and about typing into other programs */
  access?: {
    state(): Omit<MacAccess, 'automationDenied'>
    /** shows the question of macOS about the microphone */
    askMic(): Promise<boolean>
    allow(what: 'mic' | 'control' | 'automation'): Promise<void>
  }
  wait(ms: number): Promise<void>
  now(): number
}

/** a recording shorter or quieter than this is not sent to be transcribed: models make words up from silence */
const MIN_SAMPLES = SAMPLE_RATE * 0.3
const MIN_PEAK = 150
/** how long the small window has to hand over the recording */
const HANDOVER_MS = 30_000
const CLEANUP_MS = 20_000
/** without a way to see the keys, presses closer than this are the keyboard repeating itself */
const REPEAT_MS = 800
/** longer than any system waits before repeating a held key, so a press after this is a new one */
const NEW_PRESS_MS = 1_500
const DONE_MS = 1_200
const TOLD_MS = 5_000
const LONG_MS = 12_000

const PROBLEMS: Record<PasteProblem, DictationMessage> = { elevated: 'copied_elevated', password: 'password_field', keys_held: 'copied_keys_held', moved: 'copied_moved', changed: 'clipboard_changed', no_keys: 'copied', failed: 'copied', not_allowed: 'copied_not_allowed', no_automation: 'copied_no_automation', asking: 'copied_asking' }
/** these say what to do, which takes longer to read */
const LONG: DictationMessage[] = ['copied_not_allowed', 'copied_no_automation', 'copied_asking', 'pasted_unsure', 'microphone_asking']

interface Active {
  id: number
  abort: AbortController
  timers: NodeJS.Timeout[]
  /** true once the paste has begun, when it can no longer be taken back */
  typing: boolean
  /** the app or the computer locked after the person finished: the words are kept, and typed nowhere */
  kept?: boolean
  /** the window and field as the dictation started, asked so that the program in front describes itself early */
  first?: Promise<string | null | undefined>
  /** the window in front when the person finished speaking; undefined inside when it could not be told */
  window?: Promise<string | null | undefined>
}

/**
 * Where to paste, from what was in front as the dictation started and as it ended. A field whose name only came up in
 * between says nothing about having moved, so then only the window is compared.
 */
async function settled(first: Active['first'], last: NonNullable<Active['first']>): Promise<string | null | undefined> {
  const [before, after] = await Promise.all([first, last])
  if (!after) return after
  const [window] = after.split(':')
  return before === `${window}:` ? before : after
}

/** what the system says about being away, as Electron's power monitor does */
export interface Power {
  on(event: 'unlock-screen' | 'resume', fn: () => void): unknown
  getSystemIdleState(seconds: number): string
}
export function whenBack(power: Power, fn: () => void): void {
  power.on('unlock-screen', fn)
  // sleep without a lock screen ends with no unlock to wait for
  power.on('resume', () => { if (power.getSystemIdleState(1) !== 'locked') fn() })
}

export const peak = (pcm: Int16Array): number => {
  let max = 0
  for (const sample of pcm) max = Math.max(max, Math.abs(sample))
  return max
}

export function dictationModule(createPorts: (ctx: Ctx) => DictationPorts): MainModule {
  let begin = (): void => {}
  let end = (): void => {}
  let working = (): boolean => false
  return defineModule({
    id: 'dictation',
    migrations: MIGRATIONS,
    settings: {
      'dictation.enabled': z.boolean().default(false),
      'dictation.mode': z.enum(['hold', 'toggle']).default('hold'),
      'dictation.cleanup': z.boolean().default(false),
      'dictation.style': z.enum(['natural', 'formal', 'casual']).default('natural'),
      'dictation.history': z.boolean().default(true),
      'dictation.terms': z.array(z.string().trim().min(1).max(60)).max(MAX_TERMS).default([]),
      'dictation.replacements': z.array(z.object({ from: z.string().trim().min(1).max(100), to: z.string().min(1).max(1000) })).max(MAX_REPLACEMENTS).default([]),
    },
    setup(ctx) {
      const ports = createPorts(ctx)
      const { keyboard, clipboard, overlay } = ports
      const history = new History(ctx.db)
      const paste = paster(clipboard, (target, mark) => keyboard.paste(target, mark), (ms) => ports.wait(ms), () => keyboard.mark())

      /** another feature may be missing or broken */
      const maybe = <K extends keyof Services>(name: K): Services[K] | null => { try { return ctx.use(name) } catch { return null } }
      const locked = (): boolean => (maybe('privacy' as keyof Services) as { locked(): boolean } | null)?.locked() ?? false
      const unlocked = (): void => { if (locked()) throw new AppError('dictation_locked', 'Unlock the app first.') }
      const transcriber = (): TranscribeService | null => maybe('transcribe')
      const get = <T>(key: string): T => ctx.settings.get<T>(`dictation.${key}`)
      const enabled = (): boolean => get('enabled')
      const keys = (): string | null => maybe('shortcuts')?.keys('dictate') ?? null
      /** a meeting being recorded has the microphone */
      const meeting = (): boolean => { const recording = maybe('recording'); return !!recording && recording.state().state !== 'idle' }
      const microphone = (): string => { const id = ctx.settings.all()['recording.microphone']; return typeof id === 'string' && id ? id : 'default' }

      let sessions = 0
      let active: Active | null = null
      let view: OverlayView = { session: 0, phase: 'idle', mode: 'toggle', target: 'paste', message: null, startedAt: null, keys: null, microphone: 'default', fake: ctx.fake }
      let hiding: NodeJS.Timeout | undefined
      /** the latest text, for "paste last" when the history is off; never written anywhere */
      let last: string | null = null
      /** between the computer's lock screen or sleep and the unlocking */
      let gone = false
      /** what was said behind a lock, where nobody saw it, to be said again */
      let owed: DictationMessage | null = null

      const show = (next: Partial<OverlayView>): void => {
        view = { ...view, ...next }
        ctx.broadcast(dictationContract, 'view', view)
      }
      const forget = (): void => {
        for (const timer of active?.timers ?? []) clearTimeout(timer)
        active = null
        ports.escape(null)
      }
      const hide = (): void => {
        clearTimeout(hiding)
        show({ phase: 'idle', message: null, startedAt: null })
        overlay.hide()
      }
      /** ends the dictation, leaving its outcome on the small window for a moment */
      const finish = (phase: 'done' | 'error', message: DictationMessage): void => {
        forget()
        clearTimeout(hiding)
        show({ phase, message, startedAt: null })
        overlay.show()
        hiding = setTimeout(hide, message === 'pasted' || message === 'tested' ? DONE_MS : LONG.includes(message) ? LONG_MS : TOLD_MS)
      }
      const cancel = (): void => {
        if (active?.typing) return
        active?.abort.abort()
        forget()
        hide()
      }

      const stop = (): void => {
        if (!active || view.phase !== 'listening') return
        for (const timer of active.timers) clearTimeout(timer)
        const id = active.id
        active.timers = [setTimeout(() => { if (active?.id === id) finish('error', 'recorder_failed') }, HANDOVER_MS)]
        // asked now, while the person is still looking at where the text should go
        if (view.target === 'paste') active.window = settled(active.first, keyboard.target().catch(() => undefined))
        show({ phase: 'transcribing' })
      }

      const start = (target: DictationTarget, mode: DictationMode): void => {
        if (view.phase === 'listening' || view.phase === 'transcribing') return
        clearTimeout(hiding)
        const current: Active = { id: ++sessions, abort: new AbortController(), timers: [], typing: false }
        view = { ...view, session: current.id, mode, target, keys: keys(), microphone: microphone() }
        const engine = transcriber()
        // the microphone must not open before letting go of the keys can be noticed
        if (mode === 'hold' && keyboard.preparing()) { keyboard.start(); return finish('error', 'getting_ready') }
        const problem: DictationMessage | null = locked() ? 'locked' : meeting() ? 'meeting_recording' : !engine ? 'no_transcription' : !engine.ready() ? 'transcription_not_ready' : null
        // nothing is recorded when it could not be used
        if (problem) return finish('error', problem)
        const mic = ports.access?.state().mic
        if (mic === 'denied') return finish('error', 'microphone_denied')
        // asked before it opens, as what is said meanwhile would be lost
        if (mic === 'unasked') { ports.access!.askMic().catch((e: unknown) => ctx.log.warn('the microphone was not asked for', { name: (e as Error).name })); return finish('error', 'microphone_asking') }
        active = current
        owed = null
        // whoever starts a dictation is back, whatever the system last said
        gone = false
        if (target === 'paste') current.first = keyboard.target().catch(() => undefined)
        current.timers.push(setTimeout(stop, MAX_DICTATION_MS))
        ports.escape(cancel)
        overlay.show()
        show({ phase: 'listening', message: null, startedAt: ports.now() })
      }

      const clean = async (text: string, signal: AbortSignal): Promise<string> => {
        const ai = maybe('ai')
        if (!get('cleanup') || !ai?.ready()) return text
        const style = get<DictationStyle>('style')
        const terms = vocabulary(get('terms'))
        try {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(CLEANUP_MS)])
          // a provider that does not heed the signal must not hold the dictation either
          const late = new Promise<never>((_resolve, reject) => deadline.addEventListener('abort', () => reject(deadline.reason as Error), { once: true }))
          const asked = ai.complete({ messages: cleanupMessages(text, style, terms), tier: 'fast', quick: true, maxTokens: Math.min(8000, 200 + Math.ceil(text.length / 2)), signal: deadline })
          const reply = await Promise.race([asked, late])
          return reply.stopped === 'end' ? checkCleanup(text, reply.text) ?? text : text
        } catch (e) {
          if (!signal.aborted) ctx.log.warn('clean-up failed, the words are used as heard', { code: (e as { code?: string }).code })
          return text
        }
      }

      const write = async (current: Active, pcm: Int16Array): Promise<void> => {
        const over = (): boolean => current.abort.signal.aborted || active !== current
        const kept = (): boolean => !!current.kept || locked()
        const audio = pcm.length > (SAMPLE_RATE * MAX_DICTATION_MS) / 1000 ? pcm.subarray(0, (SAMPLE_RATE * MAX_DICTATION_MS) / 1000) : pcm
        if (audio.length < MIN_SAMPLES || peak(audio) < MIN_PEAK) return finish('error', 'nothing_heard')
        const engine = transcriber()
        if (!engine?.ready()) return finish('error', engine ? 'transcription_not_ready' : 'no_transcription')
        let heard: string
        try {
          // the language is the transcription feature's own setting
          const result = await engine.transcribe(audio, { source: 'mic', vocabulary: vocabulary(get('terms')), signal: current.abort.signal })
          heard = result.segments.map((s) => s.text.trim()).filter(Boolean).join(' ')
        } catch (e) {
          if (over()) return
          ctx.log.warn('transcription failed', { code: (e as { code?: string }).code, name: (e as Error).name })
          return finish('error', 'transcription_failed')
        }
        if (over()) return
        if (!heard) return finish('error', 'nothing_heard')
        // cleaned as heard and replaced here afterwards, so what a replacement writes is never sent anywhere
        const tidy = kept() ? heard : await clean(heard, current.abort.signal)
        if (over()) return
        const text = applyReplacements(tidy, get<Replacement[]>('replacements')).trim()
        if (!text) return finish('error', 'nothing_heard')

        if (view.target === 'test') {
          if (kept()) return finish('error', 'locked')
          ctx.broadcast(dictationContract, 'tested', { text })
          return finish('done', 'tested')
        }
        last = text
        let saved = false
        if (get('history')) {
          try {
            history.add(text, Math.round((audio.length / SAMPLE_RATE) * 1000), ports.now())
            saved = true
            ctx.broadcast(dictationContract, 'history', null)
          } catch (e) { ctx.log.error('could not keep the dictation', { name: (e as Error).name }) }
        }
        // locked while we were working: the words are typed nowhere, and the person is told where they are
        if (kept()) {
          const message: DictationMessage = saved ? 'locked_history' : 'locked_last'
          if (gone || locked()) owed = message
          return finish('error', message)
        }
        current.typing = true
        // Esc belongs to the program in front again while it receives the text
        ports.escape(null)
        const outcome = await type(text, await current.window)
        ctx.log.info('dictated', { characters: text.length, outcome: outcome.message })
        // dictation may have been switched off meanwhile
        if (active === current) finish(outcome.phase, outcome.message)
      }

      const type = async (text: string, target: string | null | undefined): Promise<{ phase: 'done' | 'error'; message: DictationMessage }> => {
        try {
          // not knowing where the person was is no licence to type wherever they are now
          if (target === undefined) {
            await clipboard.writeText(text)
            return { phase: 'done', message: 'copied' }
          }
          const result = await paste(text, target)
          automationDenied = !result.pasted && result.problem === 'no_automation'
          return { phase: 'done', message: !result.pasted ? PROBLEMS[result.problem] : result.unsure ? 'pasted_unsure' : result.unchecked ? 'pasted_unchecked' : 'pasted' }
        } catch (e) {
          ctx.log.warn('could not use the clipboard', { name: (e as Error).name })
          return { phase: 'error', message: 'paste_failed' }
        }
      }

      let automationDenied = false
      let pastingLast = false
      const pasteLast = async (): Promise<void> => {
        if (pastingLast || !enabled() || view.phase === 'listening' || view.phase === 'transcribing') return
        const session = ++sessions
        view = { ...view, session, target: 'paste' }
        if (locked()) return finish('error', 'locked')
        const text = last ?? history.latest()?.text
        if (!text) return finish('error', 'nothing_to_paste')
        pastingLast = true
        try {
          const outcome = await type(text, await keyboard.target().catch(() => undefined))
          // a new dictation may have started meanwhile: the window is its now
          if (view.session === session && enabled()) finish(outcome.phase, outcome.message)
        } finally { pastingLast = false }
      }

      // --- the shortcut
      let held: AbortController | null = null
      let pressedAt = 0
      /** the keys could not be watched: repeats have to be told apart by their timing */
      let blind = false
      const press = (): void => {
        if (!enabled()) return
        const now = ports.now()
        const since = now - pressedAt
        pressedAt = now
        // while the keys are down, the system repeats the shortcut
        if (held) {
          // a press well apart is a new one, even when the helper has not answered yet
          if (view.mode !== 'toggle' || view.phase !== 'listening' || since < NEW_PRESS_MS) return
          held.abort()
          held = null
        }
        if ((!keyboard.holdSupported || blind) && since < REPEAT_MS) return
        const wanted: DictationMode = keyboard.holdSupported ? get('mode') : 'toggle'
        const starting = view.phase !== 'listening' && view.phase !== 'transcribing'
        if (starting) start('paste', wanted)
        else if (view.mode === 'toggle') stop()
        const combination = keys()
        if (!keyboard.holdSupported || !combination) return
        const watching = new AbortController()
        held = watching
        const session = view.session
        // hold mode ends when the keys are let go; in toggle mode this only tells the next press apart from a repeat
        const mine = (): boolean => starting && view.session === session && view.mode === 'hold' && view.phase === 'listening'
        keyboard.waitRelease(combination, watching.signal).then(
          (end) => {
            if (end !== 'aborted') blind = false
            if (!mine()) return
            if (end === 'released') stop()
            else if (end === 'cancelled') cancel()
          },
          () => {
            // the keys cannot be watched: the person presses again to finish
            blind = true
            if (mine()) show({ mode: 'toggle' })
            pressedAt = ports.now()
          },
        ).finally(() => { if (held === watching) held = null })
      }

      // --- switching it on and off
      const offer = (): void => {
        const shortcuts = maybe('shortcuts')
        shortcuts?.add({ id: 'dictate', label: 'dictation.shortcut', keys: 'Ctrl+Alt+Space', run: press })
        shortcuts?.add({ id: 'dictationLast', label: 'dictation.shortcut.last', keys: null, run: () => { void pasteLast() } })
      }
      let on = false
      const apply = (): void => {
        if (enabled() === on) return
        on = enabled()
        if (on) {
          keyboard.start()
          overlay.prepare()
          offer()
        } else {
          held?.abort()
          held = null
          active?.abort.abort()
          forget()
          hide()
          maybe('shortcuts')?.remove('dictate')
          maybe('shortcuts')?.remove('dictationLast')
          keyboard.stop()
          overlay.close()
        }
      }
      ctx.bus.on('setting.changed', ({ key }) => { if (key === 'dictation.enabled') apply() })
      // nobody is there to finish it, and the microphone must not stay open behind a locked screen; words already
      // spoken are still worked out and kept
      const away = (): void => {
        if (!active) return
        if (view.phase === 'listening') cancel()
        else active.kept = true
      }
      const back = (): void => {
        if (!owed || active || !enabled() || locked()) return
        const message = owed
        owed = null
        finish('error', message)
      }
      ports.onAway(() => { gone = true; away() })
      ports.onBack(() => { gone = false; back() })
      ctx.bus.on('privacy.lockChanged', ({ locked }) => { if (locked) away(); else if (!gone) back() })
      ctx.bus.on('recording.started', () => {
        if (!active || view.phase !== 'listening') return
        active.abort.abort()
        finish('error', 'meeting_recording')
      })
      ctx.bus.on('library.restored', () => ctx.broadcast(dictationContract, 'history', null))
      begin = apply
      // from the first word until its text is in the history
      working = () => active !== null
      end = () => {
        held?.abort()
        active?.abort.abort()
        forget()
        clearTimeout(hiding)
        keyboard.stop()
        overlay.close()
      }

      const status = (): DictationStatus => {
        const engine = transcriber()
        const ai = maybe('ai')
        return {
          platform: ports.platform, enabled: enabled(), holdSupported: keyboard.holdSupported, pasting: keyboard.pasting(), keys: keys(),
          transcription: !engine ? 'missing' : engine.ready() ? 'ready' : 'not_ready',
          cleanup: !ai ? 'missing' : ai.ready() ? 'ready' : 'not_ready',
          ...(ports.access ? { mac: { ...ports.access.state(), automationDenied } } : {}),
        }
      }

      ctx.handle(dictationContract, {
        status,
        view: () => view,
        start: ({ target }) => {
          if (!enabled()) throw new AppError('dictation_off', 'Turn dictation on first.')
          start(target, 'toggle')
        },
        stop,
        cancel,
        submit: async ({ session, pcm }) => {
          const current = active
          if (!current || current.id !== session || view.phase !== 'transcribing') return
          // one recording for each dictation
          if (!current.timers.length) return
          for (const timer of current.timers) clearTimeout(timer)
          current.timers = []
          await write(current, pcm)
        },
        failed: ({ session, reason }) => { if (active?.id === session) finish('error', reason) },
        allow: async ({ what }) => { await ports.access?.allow(what) },
        history: () => { unlocked(); return history.list() },
        copy: async ({ id }) => {
          unlocked()
          const entry = history.get(id)
          if (!entry) throw new AppError('dictation_gone', 'This dictation was removed.')
          await clipboard.writeText(entry.text)
        },
        remove: ({ id }) => {
          unlocked()
          if (history.get(id)?.text === last) last = null
          history.remove(id)
          ctx.broadcast(dictationContract, 'history', null)
        },
        clear: () => {
          unlocked()
          last = null
          history.clear()
          ctx.broadcast(dictationContract, 'history', null)
        },
      })
    },
    start() { begin() },
    busy: () => (working() ? 'dictation_active' : null),
    stop() { end() },
  })
}
