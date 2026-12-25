import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeError } from './uncaught'

const MAX_BYTES = 5_000_000
let file: string | null = null
let written = false

export function logTo(path: string): void { mkdirSync(dirname(path), { recursive: true }); file = path }
/** The log's file, if the last thing said really got there. */
export const loggedTo = (): string | null => (written ? file : null)

/** An error, or a thing thrown that only looks like one. Nothing that is logged on purpose has these keys. */
const errorLike = (d: unknown): boolean => d instanceof Error
  || (typeof d === 'object' && d !== null && ['message', 'stack'].some((key) => typeof (d as Record<string, unknown>)[key] === 'string'))

/** An error, wherever it is in what is logged, becomes its kind, code and place: its message may quote a note, a folder or an address. */
function described(data: unknown): string {
  try {
    // whatever was thrown can end up here, also a loose text
    if (typeof data !== 'object' || data === null || errorLike(data)) return JSON.stringify(safeError(data))
    // the holder and not the value, which an error's own toJSON may already have turned into its words
    return JSON.stringify(data, function (this: Record<string, unknown>, key, value: unknown) { return errorLike(this[key]) ? safeError(this[key]) : value })
  } catch { return '{"unreadable":true}' }
}

/** Never log note text, transcripts, names, tokens or addresses: only what happened, ids and counts. */
function write(level: string, scope: string, message: string, data?: unknown): void {
  const extra = data === undefined ? '' : ` ${described(data)}`
  const line = `${new Date().toISOString()} ${level} [${scope}] ${message}${extra}\n`
  if (process.env.NODE_ENV !== 'test') process.stdout.write(line)
  written = false
  if (!file) return
  try {
    try { if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.old`) } catch { /* no file yet */ }
    appendFileSync(file, line)
    written = true
  } catch { /* logging must never break the app */ }
}

export const logger = (scope: string) => ({
  info: (m: string, d?: unknown) => write('info', scope, m, d),
  warn: (m: string, d?: unknown) => write('warn', scope, m, d),
  error: (m: string, d?: unknown) => write('error', scope, m, d),
})
export type Logger = ReturnType<typeof logger>
