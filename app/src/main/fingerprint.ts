import { createHash } from 'node:crypto'
import { shape } from '@shared/shape'
import { currentMentions } from '@shared/mentions'
import type { Doc } from '@shared/types'

/**
 * Tells whether two documents say the same in the same form, so a ticked task or a word made bold counts as an edit.
 * What an editor adds on its own when it loads a document (empty attributes, link targets) does not,
 * and neither does the new name of someone the text mentions.
 */
export function fingerprint(doc: Doc | null): string {
  return doc ? createHash('sha256').update(JSON.stringify(shape(currentMentions(doc, (id) => ({ id, name: '-' }))))).digest('base64url') : ''
}
