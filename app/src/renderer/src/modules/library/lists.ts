import { MOST_IDS } from '@shared/contracts/notes'

/** Runs `run` on the ids a batch at a time and stops at the first that fails: `done` are those of the batches that went through. */
export async function inBatches(ids: string[], run: (some: string[]) => Promise<unknown>): Promise<{ done: string[]; error?: unknown }> {
  for (let i = 0; i < ids.length; i += MOST_IDS) {
    try { await run(ids.slice(i, i + MOST_IDS)) } catch (error) { return { done: ids.slice(0, i), error } }
  }
  return { done: ids }
}

/**
 * The row that takes the focus when those in `gone` leave the list: the focused one if it stays, else the first to stay
 * after it, else the last before it. Without a focused row, the first of those leaving stands for it.
 */
export function rowAfter(ids: string[], gone: ReadonlySet<string>, focused: string | undefined): string | undefined {
  const at = focused !== undefined && ids.includes(focused) ? ids.indexOf(focused) : Math.max(0, ids.findIndex((id) => gone.has(id)))
  return ids.slice(at).find((id) => !gone.has(id)) ?? ids.slice(0, at).findLast((id) => !gone.has(id))
}
