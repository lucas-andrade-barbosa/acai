/** The worker that reads one feed and answers once. */
import { parentPort, workerData } from 'node:worker_threads'
import { AppError } from '@shared/contract'
import { readIcs } from './ics'

const { text, from, to } = workerData as { text: string; from: number; to: number }
try {
  parentPort!.postMessage({ ok: true, feed: readIcs(text, from, to) })
} catch (e) {
  parentPort!.postMessage({ ok: false, code: e instanceof AppError ? e.code : 'calendar_not_ics', message: e instanceof Error ? e.message : String(e) })
}
