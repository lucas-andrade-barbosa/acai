import type { Id } from '@shared/types'
import type { Ctx } from './core/module'

/** The app lock is another feature: without it nothing is ever locked. */
export function locked(ctx: Pick<Ctx, 'use'>): boolean {
  let privacy
  try { privacy = ctx.use('privacy') } catch { return false }
  return privacy.locked()
}
/** A part of the meeting is still to be read from its sound: what is written now would be about the other part. */
export function halfHeard(ctx: Pick<Ctx, 'use'>, noteId: Id): boolean {
  try { return !!ctx.use('recording').waitsForWords?.(noteId) } catch { return false }
}
/**
 * For work that sends a meeting to an AI service with nobody asking: it does not start while the app is locked. The feature
 * writes down what is waiting, so closing the app does not lose it, and goes on here.
 */
export const onUnlock = (ctx: Ctx, goOn: () => void): void => { ctx.bus.on('privacy.lockChanged', (now) => { if (!now.locked) goOn() }) }
