/**
 * What an error nobody caught does. Without this Electron shows its own box and the app stands still until somebody answers,
 * also while quitting. Nothing here needs Electron, so it can be tested.
 */
import type { MainLang } from './lang'

/** Before the first window there is nothing to go on with; while quitting nothing is said and the quit goes on. */
export type Phase = 'starting' | 'running' | 'quitting'

export interface UncaughtPorts {
  phase(): Phase
  now(): number
  log(message: string, data: unknown): void
  /** says that something went wrong, without waiting for an answer */
  tell(): void
  /** says that the app could not start, and ends it */
  cannotStart(): void
}

const FRAME = /^\s+at (?:(?:async )?(?:new )?([\w.$<>[\] ]{1,120}?) \()?(?:[^()]*[\\/])?([\w.-]+):(\d+):(\d+)\)?$/

export interface SafeError { kind: string; code?: string | number; errcode?: number; at: string[]; cause?: SafeError; errors?: SafeError[] }

/** a constant of Node or a library, or one of the app's own (`speech_refused`); a key or a sentence is neither */
const CODE = /^(?:[A-Z][A-Z0-9_]{1,60}|[a-z]{2,20}(?:_[a-z]{2,20}){0,6})$/
/** what an error came from says more than the error itself, but a chain can be long, or go round */
const DEEPEST = 3
const MOST_ERRORS = 3

/**
 * What of an error may be written down: its kind, its code and where in the code it happened, and the same of what caused it.
 * Never its message, which may quote a note, an address or a key, and never the folders of a path, which carry the person's name.
 */
export function safeError(e: unknown, depth = 0): SafeError {
  if (!(e instanceof Error)) return { kind: typeof e, at: [] }
  const { code, errcode, cause, errors } = e as { code?: unknown; errcode?: unknown; cause?: unknown; errors?: unknown }
  const message = String(e.message)
  const stack = typeof e.stack === 'string' ? e.stack : ''
  // the frames come after the message; when it cannot be found there, none of the lines can be trusted
  const from = message ? stack.indexOf(message) : 0
  const lines = from < 0 ? [] : stack.slice(from + message.length).split('\n')
  return {
    kind: /^\w{1,40}$/.test(e.name) ? e.name : 'Error',
    ...((typeof code === 'string' && CODE.test(code)) || Number.isInteger(code) ? { code: code as string | number } : {}),
    // which rule of the database was broken
    ...(Number.isInteger(errcode) ? { errcode: errcode as number } : {}),
    at: lines.flatMap((line) => {
      const m = FRAME.exec(line.replace(/\r$/, ''))
      return m ? [`${m[1] ? `${m[1]} ` : ''}${m[2]}:${m[3]}:${m[4]}`] : []
    }).slice(0, 12),
    ...(cause !== undefined && depth < DEEPEST ? { cause: safeError(cause, depth + 1) } : {}),
    ...(Array.isArray(errors) && errors.length && depth < DEEPEST ? { errors: errors.slice(0, MOST_ERRORS).map((one) => safeError(one, depth + 1)) } : {}),
  }
}

/** The same error is written this many times, so one that repeats without end does not push everything else out of the log. */
const WRITTEN = 3
const MOST_KINDS = 100
/** The person hears of one place in the code once, and at most once in this time, so an app left open for days still tells of a new problem. */
export const TELL_APART = 24 * 3_600_000

/**
 * An error thrown with nobody to catch it, or a promise that failed with nobody waiting for it. The second is only written down:
 * most are harmless, such as a page whose window closed while it loaded, and what waits for the start says itself when that fails.
 */
export type Uncaught = 'error' | 'promise'

export function uncaughtHandler(ports: UncaughtPorts): (e: unknown, what: Uncaught) => void {
  const seen = new Map<string, number>()
  const told = new Set<string>()
  let toldAt = -Infinity
  let ended = false
  // whatever fails in here must stay here: an error thrown by this handler would end the process
  const attempt = (work: () => void): void => { try { work() } catch { /* nothing left to do about it */ } }
  return (e, what) => attempt(() => {
    const safe = safeError(e)
    const place = `${what} ${safe.kind} ${safe.code ?? ''} ${safe.at[0] ?? ''}`
    // past the limit all new ones count as one
    const key = seen.has(place) || seen.size < MOST_KINDS ? place : `${what} others`
    const times = (seen.get(key) ?? 0) + 1
    seen.set(key, times)
    const phase = ports.phase()
    if (times <= WRITTEN) attempt(() => ports.log(`nobody caught ${what === 'error' ? 'an error' : 'a failed promise'} (${phase})`, safe))
    if (what === 'promise') return
    if (phase === 'starting') {
      if (!ended) { ended = true; ports.cannotStart() }
    } else if (phase === 'running' && !told.has(key) && ports.now() - toldAt >= TELL_APART) { told.add(key); toldAt = ports.now(); ports.tell() }
  })
}

/** Both of Node's ways of saying that an error reached nobody. Having a listener is also what keeps Electron's box away. */
export function catchUncaught(source: { on(event: 'uncaughtException' | 'unhandledRejection', listener: (e: unknown) => void): unknown }, handle: (e: unknown, what: Uncaught) => void): void {
  source.on('uncaughtException', (e) => handle(e, 'error'))
  source.on('unhandledRejection', (e) => handle(e, 'promise'))
}

export const UNCAUGHT_TEXT: Record<MainLang, { wrong: string; wrongDetail: string; goOn: string; restart: string; noStart: string; noStartDetail: string; noStartLog: string }> = {
  'pt-BR': {
    wrong: 'Algo deu errado no Açaí',
    wrongDetail: 'O Açaí continua aberto. Se alguma coisa parar de responder, reinicie o aplicativo; reiniciar interrompe uma gravação em andamento, e você pode continuá-la depois. O erro foi anotado no registro do aplicativo, neste computador, sem o conteúdo das suas notas.',
    goOn: 'Continuar', restart: 'Reiniciar o Açaí',
    noStart: 'O Açaí não conseguiu abrir',
    noStartDetail: 'O aplicativo vai fechar. Tente abrir de novo; se acontecer outra vez, reinicie o computador.',
    noStartLog: 'O erro foi anotado em:',
  },
  en: {
    wrong: 'Something went wrong in Açaí',
    wrongDetail: 'Açaí is still open. If something stops responding, restart the app; restarting interrupts a recording in progress, and you can continue it afterwards. The error was written to the app’s log on this computer, without the content of your notes.',
    goOn: 'Continue', restart: 'Restart Açaí',
    noStart: 'Açaí could not start',
    noStartDetail: 'The app will close. Try opening it again; if this happens again, restart your computer.',
    noStartLog: 'The error was written to:',
  },
}
