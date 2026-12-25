import { randomUUID } from 'node:crypto'
import { AppError } from '@shared/contract'
import type { Group, OfferKind, OfferRead, TeamOffer, TeamState } from '@shared/contracts/team'
import type { Id } from '@shared/types'
import type { Ctx } from '../../core/module'
import { appLanguage } from '../../language'
import type { HandedTexts } from '../../services'
import { groups, markOf, nameOf, offered, offers, saved, seen, type Words } from './texts'

interface Copy { offer_id: Id; kind: OfferKind; item_id: Id; version: number; words: string }
type Texts = HandedTexts<Words['text']>
const codeOf = (e: unknown): string => (e instanceof AppError ? e.code : '')

/** What colleagues offer each other. The server holds the offers; here is only which text came from which of them. */
export class Team {
  /** the offers read since the app opened: only what was shown can be kept */
  private shown = new Map<Id, { version: number; kind: OfferKind; words: Words }>()
  constructor(private ctx: Ctx, private changed: () => void) {}

  private texts(kind: OfferKind): Texts { return this.ctx.use(kind === 'template' ? 'templateTexts' : 'recipeTexts') as Texts }
  private local(kind: OfferKind, id: Id): Words | null { return this.texts(kind).read(id) }
  /** The copy taken from an offer, while it is here. */
  private copyOf(offerId: Id, kind: OfferKind): (Copy & { now: Words }) | null {
    const row = this.ctx.db.get<Copy>('SELECT * FROM team_copies WHERE offer_id = :offerId AND kind = :kind', { offerId, kind })
    const now = row && this.local(kind, row.item_id)
    return row && now ? { ...row, now } : null
  }
  private async fetch() { return this.ctx.use('server').request('GET', '/api/v1/offers', undefined, offers) }

  async list(): Promise<TeamState> {
    const server = this.ctx.use('server')
    if (!server.user()) return { state: 'none', offers: [], workspaces: [] }
    const workspaces = server.workspaces()
    try {
      return { state: 'ready', workspaces, offers: (await this.fetch()).map(({ mark, ...o }): TeamOffer => {
        const own = o.mine && o.itemId ? this.local(o.kind, o.itemId) : null, copy = o.mine ? null : this.copyOf(o.id, o.kind)
        return { ...o, name: nameOf(o.kind, o.name, appLanguage(this.ctx.settings)), differs: own && markOf(o.kind, own) !== mark, copy: copy && { itemId: copy.item_id, newer: o.version > copy.version } }
      }) }
    } catch (e) {
      // a server from before offers has no such address
      const state = ({ server_sign_in: 'none', server_offline: 'offline', server_not_found: 'old' } as const)[codeOf(e)]
      if (!state) throw e
      return { state, offers: [], workspaces: state === 'none' ? [] : workspaces }
    }
  }
  groups(workspaceId: Id): Promise<Group[]> { return this.ctx.use('server').request('GET', `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/groups`, undefined, groups) }

  async offer(o: { kind: OfferKind; itemId: Id; workspaceId: Id; audience: 'workspace' | 'groups'; groups: Id[]; revision: number }): Promise<void> {
    // its id is asked again, as an earlier try may have arrived without its answer. What the person saw is not: who sees it may have been narrowed on another computer
    const old = (await this.fetch()).find((x) => x.mine && x.kind === o.kind && x.itemId === o.itemId && x.workspaceId === o.workspaceId)
    const words = this.local(o.kind, o.itemId)
    if (!words) throw new AppError('team_text_gone', 'This text is no longer here.')
    await this.ctx.use('server').request('PUT', `/api/v1/workspaces/${encodeURIComponent(o.workspaceId)}/offers/${old?.id ?? randomUUID()}`,
      { kind: o.kind, itemId: o.itemId, ...words, audience: o.audience, groups: o.groups, base: o.revision, mark: markOf(o.kind, words) }, saved).finally(this.changed)
  }
  async remove(id: Id): Promise<void> {
    await this.ctx.use('server').request('DELETE', `/api/v1/offers/${encodeURIComponent(id)}`).catch((e: unknown) => { if (codeOf(e) !== 'server_offer_ended') throw e })
    this.changed()
  }

  /** After a backup was put back: what was read before may no longer be what the person has. */
  forget(): void { this.shown.clear(); this.changed() }

  async read(id: Id): Promise<OfferRead> {
    const { mark: _, ...o } = await this.ctx.use('server').request('GET', `/api/v1/offers/${encodeURIComponent(id)}`, undefined, offered)
    const words = seen(o.kind, o, appLanguage(this.ctx.settings))
    if (!words) throw new AppError('team_empty', 'There is nothing in this text.')
    this.shown.set(o.id, { version: o.version, kind: o.kind, words })
    const copy = this.copyOf(o.id, o.kind)
    return {
      ...o, ...words, cleaned: markOf(o.kind, { ...words, name: o.name }) !== markOf(o.kind, o),
      copy: copy && { name: copy.now.name, newer: o.version > copy.version, changed: markOf(o.kind, copy.now) !== copy.words, runs: this.texts(o.kind).runs(copy.item_id) },
    } as OfferRead
  }
  take({ id, version, as }: { id: Id; version: number; as: 'new' | 'replace' }): { itemId: Id; name: string } {
    const shown = this.shown.get(id)
    if (shown?.version !== version) throw new AppError('team_unread', 'Read this text before keeping it.')
    const { kind, words } = shown, texts = this.texts(kind)
    const kept = this.ctx.db.tx(() => {
      const copy = this.copyOf(id, kind)
      if (as === 'replace' && !copy) throw new AppError('team_text_gone', 'This text is no longer here.')
      const itemId = as === 'replace' ? copy!.item_id : texts.add(words.name, words.text)
      if (as === 'replace') texts.put(itemId, words.name, words.text)
      // as it was kept: the name may have got a number
      const now = this.local(kind, itemId)!
      this.ctx.db.run(`INSERT INTO team_copies (offer_id, kind, item_id, version, words) VALUES (:id, :kind, :itemId, :version, :words)
        ON CONFLICT (offer_id) DO UPDATE SET kind = excluded.kind, item_id = excluded.item_id, version = excluded.version, words = excluded.words`, { id, kind, itemId, version, words: markOf(kind, now) })
      return { itemId, name: now.name }
    })
    this.changed()
    return kept
  }
}
