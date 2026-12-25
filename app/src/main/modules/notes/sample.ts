import type { Note } from '@shared/types'

/*
 * The invented meeting the introduction makes. It can be opened, searched on screen and asked about on its own page like
 * any note, but it did not happen: whatever reads across notes or hands them outside the app (chat over many notes, the
 * local API, connectors, automations) leaves it out, using what is here.
 */

/** what the note is made with */
export const SAMPLE = { source: 'demo', meta: { sample: true } } as const

export const isSample = (note: Pick<Note, 'source' | 'meta'>): boolean => note.source === SAMPLE.source && note.meta.sample === true

/** The same in SQL, true or false for a row of `notes` known by `row`. */
export const sampleSql = (row = 'n'): string => `(${row}.source = '${SAMPLE.source}' AND COALESCE(json_extract(${row}.meta, '$.sample'), 0) = 1)`
