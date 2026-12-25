/** The longest pause there is: from one morning to the next, a clock change included. */
const LONGEST = 25 * 3_600_000

/** An end further away than any pause reaches was set by a clock that was wrong. */
export const impossiblePause = (stored: unknown, now: number): boolean => typeof stored === 'number' && stored - now > LONGEST

/** Until when notices are paused, or null. */
export const activePause = (stored: unknown, now: number): number | null =>
  typeof stored === 'number' && stored > now && !impossiblePause(stored, now) ? stored : null
