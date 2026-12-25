/** For questions that may be asked again before they are answered: only the answer to the newest one counts, and none after `drop`. */
export function latest() {
  let turn = 0
  return {
    ask<T>(work: Promise<T>, done: (value: T) => void, failed: (e: unknown) => void): void {
      const mine = ++turn
      work.then((v) => { if (mine === turn) done(v) }, (e: unknown) => { if (mine === turn) failed(e) })
    },
    drop(): void { turn++ },
  }
}
