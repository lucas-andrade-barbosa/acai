import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** A screen or a window that can be put in a note as a picture. */
export interface SnapshotSource { id: string; kind: 'screen' | 'window'; name: string; /** a small picture, as a data address */ preview: string }

export const snapshotsContract = defineContract('snapshots', {
  /** what is on the screen now; asked only while the person chooses */
  sources: method(noInput).returns<SnapshotSource[]>(),
  /** the picture in full size; it is not stored here */
  take: method(z.object({ id: z.string().max(200) })).returns<{ mime: string; data: Uint8Array }>(),
}, {})
