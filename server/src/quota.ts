/** One person cannot fill the disk: the note text they shared, or last wrote into a folder, and what they offer to colleagues is bounded. */
import type { App } from './app.ts'
import { HttpError } from './errors.ts'

/** Stored size of one row's text. SQLite knows it without reading the text. */
export const SHARE_BYTES = '(octet_length(doc) + COALESCE(octet_length(transcript), 0))'
export const FOLDER_BYTES = '(COALESCE(octet_length(user_doc), 0) + COALESCE(octet_length(ai_doc), 0))'
export const OFFER_BYTES = 'octet_length(body)'

/**
 * Refuses a write that would take the person over their limit. `was` is what the row being written holds now,
 * and `counted` how much of it is already on their account. Making something smaller is always allowed.
 * What they wrote in the folders of a workspace they have left does not count: they can no longer take it out.
 */
export function assertRoom(app: App, userId: string, size: number, was = 0, counted = was): void {
  if (size <= was) return
  const { used } = app.db.get<{ used: number }>(`SELECT
    COALESCE((SELECT SUM(${SHARE_BYTES}) FROM shares WHERE owner_id = :userId), 0) +
    COALESCE((SELECT SUM(${OFFER_BYTES}) FROM offers WHERE owner_id = :userId), 0) +
    COALESCE((SELECT SUM(${FOLDER_BYTES}) FROM folder_notes WHERE updated_by = :userId
      AND folder_id IN (SELECT f.id FROM folders f JOIN members m ON m.workspace_id = f.workspace_id AND m.user_id = :userId)), 0) AS used`, { userId })!
  if (used - counted + size > app.config.shareQuotaBytes) throw new HttpError(413, 'quota_full')
}
