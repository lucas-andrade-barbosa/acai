/** Note templates and chat recipes that colleagues offer each other through the server. */
import { z } from 'zod'
import type { Group, Offer, OfferedText, OfferKind, RecipeText, TemplateText, WorkspaceRef } from '../../../../server/src/protocol'
import { defineContract, method, noInput } from '../contract'
import type { Id } from '../types'

export type { Group, OfferKind, RecipeText, TemplateText }

export interface TeamOffer extends Offer {
  /** one's own: the text here says something else than colleagues see; null when it is not here */
  differs: boolean | null
  /** someone else's: the copy taken from it, while it is here */
  copy: { itemId: Id; /** a newer version is offered than the one taken */ newer: boolean } | null
}
export type OfferRead = OfferedText & {
  /** it had characters nobody can see, which were taken out */
  cleaned: boolean
  /** the copy taken before, as it is now: `changed` by its owner since, or `runs` by itself after meetings */
  copy: { name: string; /** this version is newer than the one taken */ newer: boolean; changed: boolean; runs: boolean } | null
}
export interface TeamState {
  /** `none`: not signed in; `old`: the server does not know offers yet; `offline`: it did not answer */
  state: 'none' | 'old' | 'offline' | 'ready'
  offers: TeamOffer[]
  /** those the person is in */
  workspaces: WorkspaceRef[]
}

const kind = z.enum(['template', 'recipe'])
const id = z.object({ id: z.string().max(128) })

export const teamContract = defineContract('team', {
  list: method(noInput).returns<TeamState>(),
  groups: method(z.object({ workspaceId: z.string().max(128) })).returns<Group[]>(),
  /** offers a text of one's own as it is now, or puts what it says now in place of what was offered; `revision` is the one the person was shown, 0 for none */
  offer: method(z.object({ kind, itemId: z.string().max(128), workspaceId: z.string().max(128), audience: z.enum(['workspace', 'groups']), groups: z.array(z.string().max(64)).max(200).default([]), revision: z.number().int().min(0) })).returns<void>(),
  remove: method(id).returns<void>(),
  /** an offer whole, for the person to read; nothing is kept yet */
  read: method(id).returns<OfferRead>(),
  /** keeps what `read` showed: as a new text, or in place of the copy taken before */
  take: method(id.extend({ version: z.number().int(), as: z.enum(['new', 'replace']) })).returns<{ itemId: Id; name: string }>(),
}, {} as { changed: null })
