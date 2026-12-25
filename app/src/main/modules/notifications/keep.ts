/**
 * Windows drops a notification's buttons once nothing refers to it, so shown ones are held here.
 * A toast that only timed out is still in the Action Center and can be clicked from there.
 */
export function keeper<T>(limit = 20) {
  const alive = new Set<T>()
  return {
    add(notice: T): void {
      alive.add(notice)
      if (alive.size > limit) alive.delete(alive.values().next().value!)
    },
    closed(notice: T, reason?: string): void { if (reason !== 'timedOut') alive.delete(notice) },
    used(notice: T): void { alive.delete(notice) },
    has: (notice: T): boolean => alive.has(notice),
  }
}
