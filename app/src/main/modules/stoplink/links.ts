import { AppError } from '@shared/contract'
import type { StopLinkState } from '@shared/contracts/stoplink'
import type { Id } from '@shared/types'
import { z } from 'zod'
import type { Ctx } from '../../core/module'
import type {} from '../../services'
import type {} from '../share'

const made = z.object({ token: z.string().regex(/^[\w-]{20,128}$/), url: z.string().max(600) })
const heardShape = z.object({ askedAt: z.number().nullable() })
/** a notice being copied does not wait longer than this for a link */
const NOTICE_WAIT = 3000
/** on the server a link ends by itself after this */
const LIFE = 12 * 3_600_000

/** `server` and `user` made it, and only they are asked about it */
interface Current { token: string; url: string; noteId: Id; server: string; user: string }

/**
 * The link of the recording going on. Everything said to the server is beside the recording, never in its way: a server that is
 * slow or gone only changes what is said about the link.
 */
export class StopLinks {
  private current: Current | null = null
  private making: Promise<string> | null = null
  private unheard: StopLinkState['unheard'] = null
  private asked = false
  /** a request waiting for the recording to be paused */
  private waiting: number | null = null
  /** the note whose link the person took away: none comes back unless they ask for it */
  private removed: Id | null = null
  /** the database is closed or about to be: what is still on its way writes nothing */
  private closed = false
  /** the request already acted on: one whose confirmation got lost is not acted on again */
  private handled = 0
  private polling = false

  constructor(private ctx: Ctx, private tell: (state: StopLinkState) => void) {}

  private server() { try { return this.ctx.use('server') } catch { return null } }
  private recording() { return this.ctx.use('recording').state() }
  private running(noteId?: Id): boolean {
    const r = this.recording()
    return (r.state === 'starting' || r.state === 'recording' || r.state === 'paused') && (!noteId || r.noteId === noteId)
  }

  /** Whether the account signed in now is the one that made the link. */
  private here(c: Current): boolean {
    const server = this.server()
    return server?.url() === c.server && server.user()?.id === c.user
  }

  state(): StopLinkState {
    const c = this.current
    return { able: !!this.server()?.user(), noteId: c?.noteId ?? null, url: c?.url ?? null, unheard: c && !this.here(c) ? 'account' : this.unheard, asked: this.asked }
  }
  private changed(): void { this.tell(this.state()) }
  private write(sql: string, params: Record<string, string | number>): void {
    if (!this.closed && this.ctx.db.writable) this.ctx.db.run(sql, params)
  }

  start(): void {
    this.server()?.onChange(() => this.changed())
    void this.sweep()
  }

  make(): Promise<string> {
    const { noteId } = this.recording()
    if (!noteId || !this.running()) return Promise.reject(new AppError('stoplink_not_recording', 'A link is made while recording.'))
    this.removed = null
    if (this.current?.noteId === noteId && this.here(this.current)) return Promise.resolve(this.current.url)
    return this.making ??= this.create(noteId).finally(() => { this.making = null })
  }
  private async create(noteId: Id): Promise<string> {
    const server = this.server(), at = server?.url(), user = server?.user()
    if (!server || !at || !user) throw new AppError('server_sign_in', 'Sign in to the server first.')
    const { token, url } = await server.request('POST', '/api/v1/stop-links', undefined, made).catch((e: unknown) => {
      throw (e as { code?: string }).code === 'server_not_found' ? new AppError('stoplink_unsupported', 'This server is too old for this link.') : e
    })
    const ended = new AppError('stoplink_not_recording', 'The recording ended.')
    if (this.closed) throw ended
    this.ctx.db.run('INSERT INTO stoplink_open (token, server, user_id, created_at) VALUES (:token, :at, :user, :now)', { token, at, user: user.id, now: Date.now() })
    const link = { token, url, noteId, server: at, user: user.id }
    // the recording may have ended, or the link been taken away, while the server was answering
    if (!this.running(noteId) || this.removed === noteId) {
      void this.takeDown(link)
      throw ended
    }
    this.current = link
    // a request left waiting was for the link before this one
    this.waiting = null
    this.unheard = null
    this.asked = false
    this.changed()
    return url
  }

  async linkFor(noteId: Id): Promise<string | null> {
    if (!this.wanted(noteId)) return null
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), NOTICE_WAIT) })
    try { return await Promise.race([this.make().catch(() => null), late]) } finally { clearTimeout(timer) }
  }
  private wanted(noteId: Id): boolean {
    return !!this.ctx.settings.get<boolean>('stoplink.inNotice') && this.removed !== noteId && this.running(noteId)
  }
  /** For a notice copied in the window: the link, and whether one was meant to be there and is not. */
  async forNotice(noteId: Id): Promise<{ url: string | null; missing: boolean }> {
    const wanted = this.wanted(noteId), url = await this.linkFor(noteId)
    return { url, missing: wanted && !url }
  }

  started(noteId: Id): void {
    // resumed, here or from the recording's own buttons: the person has decided
    if (this.asked) { this.asked = false; this.changed() }
    if (this.current && this.current.noteId !== noteId) this.end()
    if (this.wanted(noteId) && this.server()?.user() && !(this.current && this.here(this.current))) {
      void this.make().catch((e) => this.ctx.log.warn('stop link not made', { code: (e as { code?: string }).code }))
    }
  }
  stopped(noteId: Id): void {
    if (this.removed === noteId) this.removed = null
    if (this.current?.noteId === noteId) this.end()
  }
  /** The person takes the link away, and whoever has it can no longer pause the recording. */
  remove(): void {
    this.removed = this.recording().noteId
    this.end()
  }

  private end(): void {
    const c = this.current
    if (!c) return
    this.current = null
    this.waiting = null
    this.asked = false
    this.unheard = null
    this.changed()
    void this.takeDown(c)
  }

  /** Only the account that made it can: under another one it stays written, for when that one is back. */
  private async takeDown(link: { token: string; server: string; user: string }): Promise<void> {
    try {
      const server = this.server()
      if (server?.url() !== link.server || server.user()?.id !== link.user) return
      await server.request('DELETE', `/api/v1/stop-links/${link.token}`)
    } catch (e) {
      // kept, and tried again
      if ((e as { code?: string }).code !== 'server_not_found') return
    }
    this.write('DELETE FROM stoplink_open WHERE token = :token', { token: link.token })
  }
  /** Links of recordings that ended without the server hearing of it: the app closed, or had no network. */
  async sweep(): Promise<void> {
    if (this.closed || !this.ctx.db.writable) return
    this.write('DELETE FROM stoplink_open WHERE created_at < :old', { old: Date.now() - LIFE })
    const server = this.server(), at = server?.url(), user = server?.user()
    if (!at || !user) return
    for (const { token } of this.ctx.db.all<{ token: string }>('SELECT token FROM stoplink_open WHERE server = :at AND user_id = :user', { at, user: user.id })) {
      if (token !== this.current?.token) await this.takeDown({ token, server: at, user: user.id })
    }
  }

  async poll(): Promise<void> {
    const c = this.current
    if (!c || this.polling || this.closed || !this.ctx.db.writable) return
    if (!this.running(c.noteId)) return this.end()
    if (!this.here(c)) return
    this.polling = true
    try {
      const { askedAt } = await this.server()!.request('GET', `/api/v1/stop-links/${c.token}`, undefined, heardShape)
      if (this.current !== c || !this.here(c)) return
      // a pause that failed stays said until one works, or nobody is asking any more
      if (askedAt === null || this.unheard !== 'pause') this.hearing(null)
      if (askedAt === null) return
      // acted on already, and the server did not get the confirmation
      if (askedAt === this.handled) return await this.confirm(c)
      this.waiting = askedAt
      const recording = this.ctx.use('recording')
      // the last words are still written after it is paused; `paused` does not wait for them
      if (recording.state().state === 'recording') {
        try { await recording.pause() } catch (e) {
          this.ctx.log.warn('could not pause on request', { code: (e as { code?: string }).code })
          return this.hearing('pause')
        }
      }
      // still opening the devices: nothing to pause yet, and nothing is confirmed until it is paused
      if (recording.state().state === 'paused') await this.paused(c.noteId)
    } catch (e) { this.failed(c, e) } finally { this.polling = false }
  }
  /** The recording is paused: if someone asked, the person is shown it now, and the server told that the app has it. */
  async paused(noteId: Id): Promise<void> {
    const c = this.current, askedAt = this.waiting
    if (!c || c.noteId !== noteId || askedAt === null) return
    this.waiting = null
    this.hearing(null)
    this.handled = askedAt
    this.asked = true
    this.changed()
    this.ctx.bus.emit('stopLink.asked', { noteId })
    try { await this.confirm(c) } catch (e) { this.failed(c, e) }
  }
  private async confirm(c: Current): Promise<void> {
    // only now is it true that the app received it
    if (this.here(c)) await this.server()!.request('POST', `/api/v1/stop-links/${c.token}/received`)
  }
  private failed(c: Current, e: unknown): void {
    if (this.current !== c) return
    const code = (e as { code?: string }).code
    // the server no longer has it: there is no link to speak of
    if (code === 'server_not_found') {
      this.write('DELETE FROM stoplink_open WHERE token = :token', { token: c.token })
      this.current = null
      this.waiting = null
      this.changed()
    } else this.hearing(code === 'server_offline' ? 'offline' : code === 'server_sign_in' ? 'account' : 'refused')
  }
  private hearing(unheard: StopLinkState['unheard']): void {
    if (this.unheard === unheard) return
    this.unheard = unheard
    this.changed()
  }

  async answer(what: 'stop' | 'continue'): Promise<void> {
    const c = this.current
    if (!c || !this.running(c.noteId)) return
    this.asked = false
    this.changed()
    const recording = this.ctx.use('recording')
    if (what === 'stop') await recording.stop('user')
    else await recording.resume()
  }

  /** The app is closing: take the link down, without keeping the app waiting for a server. */
  async leave(): Promise<void> {
    const c = this.current
    this.current = null
    if (c) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([this.takeDown(c), new Promise<void>((done) => { timer = setTimeout(done, 2000) })])
      clearTimeout(timer)
    }
    this.closed = true
  }
}
