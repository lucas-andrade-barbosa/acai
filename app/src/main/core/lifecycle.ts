/** The parts of starting, closing and quitting that do not need Electron, so they can be tested. */

/** How long leaving waits on something before going ahead without it. */
export const QUIT_WAIT = 12_000
const STEP = 500

let questions = 0
/**
 * Call while a person is being asked something that quitting depends on, such as what to do with text
 * that could not be saved: no time limit runs while they decide. Call the returned function when they have.
 */
export function holdQuit(): () => void {
  let over = false
  questions++
  return () => { if (!over) { over = true; questions-- } }
}

/** `work`, or a failure once it has gone `ms` without an answer and with nobody being asked anything. */
export function deadline<T>(work: Promise<T>, ms = QUIT_WAIT): Promise<T> {
  return new Promise((resolve, reject) => {
    let waited = 0
    const timer = setInterval(() => {
      // the whole wait is allowed again after an answer
      waited = questions ? 0 : waited + STEP
      if (waited >= ms) { clearInterval(timer); reject(new Error(`no answer in ${ms} ms`)) }
    }, STEP)
    work.then(resolve, reject).finally(() => clearInterval(timer))
  })
}

/** Stops once, however many times quitting is asked for, and every caller waits for that same stop. */
export function stopOnce(stop: () => Promise<unknown>, exit: () => void, failed: (e: unknown) => void): () => Promise<void> {
  let done: Promise<void> | undefined
  return () => (done ??= deadline(stop()).then(() => {}, failed).then(() => exit()))
}

/** Says whether a crashed page may be loaded again: one that keeps dying is left alone. */
export function reloadBudget(limit = 3, windowMs = 60_000, now: () => number = Date.now): () => boolean {
  let times: number[] = []
  return () => {
    const t = now()
    times = times.filter((before) => t - before < windowMs)
    if (times.length >= limit) return false
    times.push(t)
    return true
  }
}
