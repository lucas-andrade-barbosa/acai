/// <reference types="electron-vite/node" />
/** Reads a feed away from the main process, so a large or hostile one cannot freeze the app. */
import { Worker } from 'node:worker_threads'
import { AppError } from '@shared/contract'
import type { Feed } from './ics'
import workerPath from './ics-worker?modulePath'

type Answer = { ok: true; feed: Feed } | { ok: false; code: string; message: string }

export function readFeed(text: string, from: number, to: number, timeoutMs = 30_000): Promise<Feed> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: { text, from, to }, resourceLimits: { maxOldGenerationSizeMb: 512 } })
    const end = (act: () => void): void => {
      clearTimeout(timer)
      void worker.terminate()
      act()
    }
    const timer = setTimeout(() => end(() => reject(new AppError('calendar_too_slow', 'This calendar takes too long to read.'))), timeoutMs)
    worker.once('message', (a: Answer) => end(() => (a.ok ? resolve(a.feed) : reject(new AppError(a.code, a.message)))))
    worker.once('error', () => end(() => reject(new AppError('calendar_too_slow', 'This calendar is too large to read.'))))
    worker.once('exit', () => end(() => reject(new AppError('calendar_not_ics', 'This calendar could not be read.'))))
  })
}
