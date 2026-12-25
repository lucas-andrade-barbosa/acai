import { randomUUID } from 'node:crypto'
import { AppError } from '@shared/contract'
import { cutEffort, readableModel, withEffort, type Effort } from '@shared/ai-models'
import { PROVIDER_IDS, type AiModel, type AiStatus, type AiTest, type AiTier, type ProviderId, type ProviderInfo, type Elsewhere } from '@shared/contracts/ai'
import type { AiMessage, AiReply, AiRequest, AiService } from '../../services'
import type { Ctx } from '../../core/module'
import { SignInDenied, TokenRefusal, TokenStore, type Tokens } from '../../lib/oauth'
import { shares, tokens } from '../../material'
import { MASK_NOTE, type Mask } from '../privacy/mask'
import { AUTH, CALLBACK, chatgptConfig, PASSING, revokeChatGPT, signInChatGPT, signInOpenRouter, type AccountDeps } from './account'
import { fakeAdapter } from './fake'
import { programAdapter, type Account, type Program } from './programs'
import { isLoopback, PROVIDERS, safeUrl, windowOf } from './providers'
import type { Adapter, NoEffort, ToolCall, ToolResult } from './types'

const MAX_STEPS = 16
/** a tool that returns a whole library would push the question out of the model's view */
const MAX_TOOL_TEXT = 60_000
const FAKE_WINDOW = 200_000
/**
 * A server on the person's computer may drop the start of a text that is too long and answer as if it had read it all,
 * so what fills more than this part of its window is refused here. The sizes are estimates, and the answer needs room too.
 */
const FULL = 0.85
/** what tools return stops earlier, so that the model can still answer */
const FULL_OF_FINDINGS = 0.75
const PICTURE = 1500
/** what a request that has seconds to answer cannot wait for */
const LONG: Effort[] = ['high', 'xhigh', 'max']
const SIGN_INS: ProviderId[] = ['chatgpt', 'openrouter']
/** the services whose own list says how long each model can think: what is not documented is not known before it says so */
const SAYS_EFFORTS: ProviderId[] = ['anthropic', 'chatgpt', 'xai', 'openrouter', 'ollama', 'custom']
const PLAN_TOKENS = 'ai.account.chatgpt'

interface Target { provider: ProviderId | 'fake'; model: string; /** only when the person chose one */ effort: Effort | null; /** one was chosen that the model is known not to accept */ lacks: boolean; adapter: Adapter; window: number; /** the server is the person's own, and may not say when a text is too long */ own: boolean }

export class Ai implements AiService {
  private plan: TokenStore
  private signingIn: AbortController | null = null

  constructor(private ctx: Ctx, private tell: () => void, private deps: AccountDeps, private refusedOnce: () => void = () => undefined) {
    this.plan = new TokenStore(ctx.secrets, PLAN_TOKENS, () => chatgptConfig(this.auth('chatgpt'), this.url('chatgpt'), this.client()), deps.http, () => this.client() || null)
  }
  /** a server the person has just connected and whose models are not known yet; only then may the first one found be taken */
  private justConnected: ProviderId | null = null

  /** how long each model can be asked to think, as last listed by its service */
  private efforts = new Map<ProviderId, Map<string, Effort[]>>()
  /** levels a model refused, in words that name the effort, though nothing said that it would, as `<model>#<level>`; the next run of the app asks again */
  private refused = new Map<ProviderId, Set<string>>()
  private forgetEfforts(id: ProviderId): void {
    this.efforts.delete(id)
    this.refused.delete(id)
  }
  private changed(): void {
    this.dropEffortInChat()
    this.tell()
  }

  // ---- the choice made in a conversation, which goes with its service as the two usual ones do
  private get inChat(): string { try { return this.ctx.settings.get<string>('chat.model') } catch { return '' /* there is no chat in this run */ } }
  /** The next question then goes to the usual model, which the conversation names. */
  private forgetInChat(id: ProviderId, gone: (model: string) => boolean = () => true): void {
    const chosen = split(this.inChat)
    if (chosen?.provider === id && gone(chosen.model)) this.ctx.settings.set('chat.model', '')
  }
  /** One that cannot be asked, as after a sign-in that ended or on another computer, waits like the usual ones until another service takes over. */
  private leaveUnusableInChat(): void {
    if (split(this.inChat) && !this.usable(this.inChat)) this.ctx.settings.set('chat.model', '')
  }
  /** An effort chosen there goes when the model does not take it, as when the usual one it was chosen for changes. */
  private dropEffortInChat(): void {
    const { ref, effort } = cutEffort(this.inChat), asked = split(ref || this.chosen('smart'))
    if (effort && !(asked && this.takes(asked, effort))) this.ctx.settings.set('chat.model', ref)
  }
  /** The model does not accept the effort chosen for it, by its own words: that is not asked again, nor shown as if it were used. */
  private refusedEffort(id: ProviderId, model: string, effort: Effort): void {
    this.refused.set(id, (this.refused.get(id) ?? new Set()).add(`${model}#${effort}`))
    for (const tier of ['fast', 'smart'] as const) if (this.chosen(tier) === `${id}/${model}#${effort}`) this.ctx.settings.set(`ai.${tier}`, `${id}/${model}`)
    this.changed()
  }
  /** The levels a model takes, or null when that is not known. */
  effortsOf(ref: string): Effort[] | null {
    const p = split(ref)
    if (!p) return null
    return this.efforts.get(p.provider)?.get(p.model) ?? this.documented(p.provider, p.model)
  }
  private accepts(id: ProviderId, model: string, effort: Effort): boolean { return !this.refused.get(id)?.has(`${model}#${effort}`) }
  private documented(id: ProviderId, model: string): Effort[] | null {
    const found = PROVIDERS[id].efforts?.(model) ?? []
    return found.length || !SAYS_EFFORTS.includes(id) ? found.filter((e) => this.accepts(id, model, e)) : null
  }
  private takes(p: { provider: ProviderId; model: string }, effort: Effort): boolean {
    return this.accepts(p.provider, p.model, effort) && (this.effortsOf(`${p.provider}/${p.model}`)?.includes(effort) ?? true)
  }

  // ---- what is set up
  ready(): boolean { return this.ctx.fake || this.usable(this.ref({})) }

  destination(): { provider: string; name: string; model: string; url: string } | null {
    const ref = this.ref({}), p = split(ref)
    if (p && this.usable(ref)) return { provider: p.provider, name: PROVIDERS[p.provider].name, model: p.model, url: this.url(p.provider) }
    return this.ctx.fake ? { provider: 'fake', name: 'fake', model: 'demo', url: '' } : null
  }

  status(): AiStatus {
    this.learnNames()
    return { ready: this.ready(), fake: this.ctx.fake && !this.usable(this.chosen('smart')), providers: PROVIDER_IDS.map((id) => this.info(id)), fast: this.chosen('fast'), smart: this.chosen('smart') }
  }
  private info(id: ProviderId): ProviderInfo {
    const def = PROVIDERS[id]
    const url = this.url(id)
    const hasKey = def.key === 'account' ? this.ctx.secrets.has(PLAN_TOKENS) : this.key(id) !== null
    // in demo and test runs only a server on this computer may be asked
    const reachable = safeUrl(url) && (!this.ctx.fake || isLoopback(url))
    const own = this.deps.programs[id]
    const configured = !!this.asksProgram(id) || reachable && (def.key === 'required' || def.key === 'account' ? hasKey : id === 'ollama' ? this.ctx.settings.get<boolean>('ai.ollama') : true)
    return { id, name: def.name, key: def.key, signIn: SIGN_INS.includes(id), featured: !!def.featured, recommended: !!def.recommended, program: own ? { name: own.name, installUrl: own.installUrl, on: !!this.asksProgram(id), accepted: this.programs()[id] ?? [], latest: this.asksProgram(id) ? own.latest() : {}, update: this.asksProgram(id) ? own.update() : null } : null, hasKey, keyUrl: def.keyUrl, url: def.ownUrl ? url : null, configured, account: def.key === 'account' ? this.stored()?.account ?? null : null }
  }
  /** Settings can be written from the page, so another address counts only where the person may choose one (and in tests). */
  private url(id: ProviderId): string {
    const own = PROVIDERS[id].ownUrl || this.ctx.fake ? this.ctx.settings.get<Record<string, string>>('ai.urls')[id] : ''
    return own || PROVIDERS[id].url
  }
  // ---- a provider's own program
  private programs(): Partial<Record<ProviderId, Elsewhere[]>> {
    return this.ctx.settings.get<Partial<Record<ProviderId, Elsewhere[]>>>('ai.programs')
  }
  private asksProgram(id: ProviderId): Program | null {
    return (this.programs()[id] && this.deps.programs[id]) || null
  }
  private ownProgram(id: ProviderId): Program {
    const program = this.deps.programs[id]
    if (!program) throw new AppError('ai_no_program', `${PROVIDERS[id].name}: no program for it`)
    return program
  }
  /** A program's short names say nothing of the version, so once in a while it is asked in the background. */
  private learnNames(): void {
    for (const id of PROVIDER_IDS) {
      const program = this.asksProgram(id)
      if (program && !program.asked()) void this.models(id).catch(() => undefined)
    }
  }
  async program(id: ProviderId): Promise<Account & { installed: boolean }> {
    const program = this.ownProgram(id), at = await program.find()
    return at ? { installed: true, ...await program.account(at) } : { installed: false, signedIn: false, elsewhere: [] }
  }
  async loginProgram(id: ProviderId): Promise<void> {
    const program = this.ownProgram(id), at = await program.find()
    if (!at) throw new AppError('ai_no_program', `${program.name} is not installed`)
    this.deps.terminal(at, program.login)
  }
  async connectProgram(id: ProviderId, accepted: Elsewhere[]): Promise<void> {
    const program = this.ownProgram(id), at = await program.find()
    if (!at) throw new AppError('ai_no_program', `${program.name} is not installed`)
    const now = await program.account(at)
    if (!now.signedIn) throw new AppError('ai_signin', `${program.name}: sign in first`)
    if (now.elsewhere.some((place) => !accepted.includes(place))) throw new AppError('ai_confirm', `${program.name}: read the warning first`)
    const again = !!this.asksProgram(id), said = split(this.inChat)
    // the service's own name for a model may be one that the program takes as well
    const kept = !again && said?.provider === id && await program.takes(at, said.model) ? said.model : null
    this.ctx.settings.set('ai.programs', { ...this.programs(), [id]: [...new Set([...(this.programs()[id] ?? []), ...now.elsewhere])] })
    // its models have names of their own
    for (const tier of ['fast', 'smart'] as const) {
      const chosen = this.chosen(tier)
      const mine = split(chosen)?.provider === id
      // confirming again keeps the model the person picked
      if (!this.usable(chosen) || (mine && !again)) this.ctx.settings.set(`ai.${tier}`, `${id}/${program.tiers[tier]}`)
    }
    if (!again) { this.forgetInChat(id, (model) => model !== kept); this.forgetEfforts(id) }
    this.leaveUnusableInChat()
    this.changed()
  }
  /** Goes back to asking the service itself, with the models it knows by name. */
  private leaveProgram(id: ProviderId): void {
    const program = this.asksProgram(id), defaults = PROVIDERS[id].models
    if (!program) return
    const { [id]: _left, ...rest } = this.programs()
    this.ctx.settings.set('ai.programs', rest)
    for (const tier of ['fast', 'smart'] as const) {
      const chosen = split(this.chosen(tier))
      if (chosen?.provider === id && defaults && program.onlyHere(chosen.model)) this.ctx.settings.set(`ai.${tier}`, `${id}/${defaults[tier]}`)
    }
    this.forgetInChat(id, (model) => program.onlyHere(model))
    this.forgetEfforts(id)
  }

  /** Where the sign-in of a service happens; only demo and test runs have another one. */
  private auth(id: 'chatgpt' | 'openrouter'): string {
    const own = this.ctx.fake ? this.ctx.settings.get<Record<string, string>>('ai.urls')[`${id}.auth`] : ''
    return own || AUTH[id]
  }
  private client(): string { return this.ctx.settings.get<string>('ai.chatgpt.client') }
  /** The stored key, only for the server it was typed for. */
  private key(id: ProviderId): string | null {
    const stored = this.ctx.secrets.get(secretOf(id))
    if (!stored) return null
    try {
      const { origin, key } = JSON.parse(stored) as { origin?: string; key?: string }
      return key && origin && origin === originOf(this.url(id)) ? key : null
    } catch { return null }
  }
  private chosen(tier: AiTier): string { return this.ctx.settings.get<string>(`ai.${tier}`) }
  private usable(ref: string): boolean { const p = split(ref); return !!p && this.info(p.provider).configured }

  /**
   * `another`: the person wants to change accounts, so the id of the one connected is not used. That one goes on working until
   * the new one does. Resolves to false when the access of the account left could not be ended there.
   */
  async signIn(id: 'chatgpt' | 'openrouter', another = false): Promise<boolean> {
    const at = { auth: this.auth(id), api: this.url(id) }
    if (this.ctx.fake && !(isLoopback(at.auth) && isLoopback(at.api))) throw new AppError('ai_offline', `${PROVIDERS[id].name}: no connection in a demo`)
    this.cancelSignIn()
    const run = (this.signingIn = new AbortController())
    try {
      if (id === 'openrouter') {
        const key = await signInOpenRouter(at, this.deps, run.signal)
        stillWanted(run.signal)
        this.setKey(id, key)
        return true
      }
      let host = this.ctx.settings.get<string>('ai.chatgpt.host')
      if (!host) this.ctx.settings.set('ai.chatgpt.host', (host = `urn:uuid:${randomUUID()}`))
      const connected = () => this.ctx.secrets.has(PLAN_TOKENS)
      const known = another ? '' : this.client()
      const keep = (clientId: string, path: string) => { this.ctx.settings.set('ai.chatgpt.client', clientId); this.ctx.settings.set('ai.chatgpt.callback', path) }
      const path = known ? this.ctx.settings.get<string>('ai.chatgpt.callback') : CALLBACK
      const { tokens, clientId } = await signInChatGPT(at, {
        clientId: known, subject: this.stored()?.subject, host, path,
        // while an account is connected, the id kept is the one that renews its access
        issued: (clientId) => { if (!run.signal.aborted && !connected()) keep(clientId, path) },
        again: (refusal) => { this.notSignedIn(refusal, true); this.refusedOnce() },
        // ending what the connected id was just given again would end the access in use with it. Not waited for
        dropped: (clientId, refresh, theirs) => { if (theirs || !(connected() && clientId === this.client())) void this.endAccess(clientId, refresh) },
      }, this.deps, run.signal).catch((e: unknown) => {
        this.notSignedIn(e, false)
        // an id that led nowhere is tied to that account: the next try registers anew, and can be with another
        if (this.signingIn === run && !connected() && !(e instanceof AppError && PASSING.has(e.code))) this.ctx.settings.set('ai.chatgpt.client', '')
        throw e
      })
      stillWanted(run.signal)
      const left = this.stored(), leftId = this.client()
      keep(clientId, path)
      this.plan.save(tokens)
      // the same id is the same access, given again
      const told = left?.refreshToken && leftId !== clientId ? this.endAccess(leftId, left.refreshToken) : Promise.resolve(true)
      this.justConnected = id
      // what the plan offers is only known by asking; without an answer the usual models are taken
      await this.models(id).catch(() => undefined)
      this.adopt(id)
      return await told
    } finally { if (this.signingIn === run) this.signingIn = null }
  }
  /** Never what was sent or received: only the answer's number, its error word and the number to ask OpenAI about. */
  private notSignedIn(e: unknown, again: boolean): void {
    const code = e instanceof AppError ? e.code : 'internal'
    if (code === 'oauth_cancelled') return
    this.ctx.log.warn('ChatGPT sign-in failed', {
      code, again,
      ...(e instanceof TokenRefusal ? { status: e.status, reason: e.reason, requestId: e.requestId } : e instanceof SignInDenied ? { reason: e.reason } : {}),
    })
  }
  /** Tells the service that an account's access is over. False when it could not be told, or took too long. */
  private endAccess(client: string, refresh: string): Promise<boolean> {
    if (this.ctx.fake && !isLoopback(this.auth('chatgpt'))) return Promise.resolve(true)
    let late: NodeJS.Timeout | undefined
    return Promise.race([
      revokeChatGPT(this.auth('chatgpt'), client, refresh, this.deps.http).then(() => true, () => false),
      new Promise<boolean>((resolve) => { late = setTimeout(resolve, 5_000, false) }),
    ]).finally(() => clearTimeout(late))
  }
  cancelSignIn(): void { this.signingIn?.abort() }
  /** An access token of the plan that will still be good, renewed if it is about to end. */
  private async renew(id: ProviderId | undefined): Promise<string | undefined> {
    if (!id || PROVIDERS[id].key !== 'account' || !this.ctx.secrets.has(PLAN_TOKENS)) return
    const before = this.ctx.secrets.get(PLAN_TOKENS)
    return this.plan.access().catch((e: unknown) => {
      if (e instanceof AppError && e.code === 'auth_expired') {
        // the sign-in is over, so it no longer counts as connected; the chosen models wait for the next one. One made meanwhile is left alone
        if (this.ctx.secrets.get(PLAN_TOKENS) === before) {
          this.plan.clear()
          this.ctx.settings.set('ai.chatgpt.client', '')
          // nor may a service connected earlier, and only now answering, take over its models
          this.justConnected = null
          this.changed()
        }
        throw new AppError('ai_signin', `${PROVIDERS[id].name}: sign in again`)
      }
      throw e instanceof AppError ? e : new AppError('ai_offline', `${PROVIDERS[id].name}: no connection`)
    })
  }
  private stored(): Tokens | null {
    try { return JSON.parse(this.ctx.secrets.get(PLAN_TOKENS) ?? 'null') as Tokens | null } catch { return null }
  }
  /** A refusal of a signed-in account is a sign-in to repeat, not a key to check. */
  private refusal(id: ProviderId | 'fake', e: unknown): unknown {
    return id !== 'fake' && PROVIDERS[id].key === 'account' && e instanceof AppError && e.code === 'ai_key' ? new AppError('ai_signin', `${PROVIDERS[id].name}: sign in again`) : e
  }

  setKey(id: ProviderId, typed: string): void {
    if (PROVIDERS[id].key === 'account') throw new AppError('ai_not_set', `${PROVIDERS[id].name}: sign in instead of typing a key`)
    // copying from a web page can bring along spaces and marks that cannot be seen
    const key = typed.replace(/[\s\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g, '')
    if (!/^[\x21-\x7e]+$/.test(key)) throw new AppError('ai_key_typed', 'This does not look like a key. Copy it again.')
    const origin = originOf(this.url(id)), before = this.info(id).configured
    if (!origin) throw new AppError('ai_not_set', 'Type the address of the server first.')
    this.ctx.secrets.set(secretOf(id), JSON.stringify({ origin, key }))
    // a key typed is a key to be used
    this.leaveProgram(id)
    // another key for a service already connected is no choice of a model
    if (before) this.changed(); else this.adopt(id)
  }
  /** Forgets the key, and the address of a server the person typed. Its models are left empty: only the person says which service gets their text next. */
  /** Resolves to false when the account could not be told to end the access; everything here is already done by then. */
  removeKey(id: ProviderId): Promise<boolean> {
    let told = Promise.resolve(true)
    // disconnecting the plan leaves a key saved here alone. With the models empty, nothing is billed to it unasked
    if (this.asksProgram(id)) {
      this.leaveProgram(id)
      this.justConnected = null
      for (const tier of ['fast', 'smart'] as const) if (split(this.chosen(tier))?.provider === id) this.ctx.settings.set(`ai.${tier}`, '')
      this.forgetInChat(id)
      this.changed()
      return told
    }
    this.ctx.secrets.delete(secretOf(id))
    if (PROVIDERS[id].key === 'account') {
      this.cancelSignIn()
      const refresh = this.stored()?.refreshToken
      this.plan.clear()
      const client = this.client()
      // the id belongs to the account that was given it, and the next sign-in may be another
      this.ctx.settings.set('ai.chatgpt.client', '')
      if (refresh) told = this.endAccess(client, refresh)
    }
    // nor may another one, connected earlier and only now answering, take over
    this.justConnected = null
    if (id === 'ollama') this.ctx.settings.set('ai.ollama', false)
    if (id === 'custom') this.ctx.settings.set('ai.urls', { ...this.ctx.settings.get<Record<string, string>>('ai.urls'), custom: '' })
    for (const tier of ['fast', 'smart'] as const) {
      if (split(this.chosen(tier))?.provider === id && !this.info(id).configured) this.ctx.settings.set(`ai.${tier}`, '')
    }
    if (!this.info(id).configured) { this.forgetInChat(id); this.forgetEfforts(id) }
    this.changed()
    return told
  }
  setUrl(id: 'ollama' | 'custom', url: string): void {
    const clean = url.replace(/\/+$/, '')
    if (clean && !safeUrl(clean)) throw new AppError('ai_bad_url', 'Use an https address, or http for this computer and the local network.')
    // a key and a model name belong to the server they were chosen for
    const moved = originOf(clean || PROVIDERS[id].url) !== originOf(this.url(id))
    if (moved || !this.info(id).configured) this.justConnected = id
    if (moved) this.ctx.secrets.delete(secretOf(id))
    this.ctx.settings.set('ai.urls', { ...this.ctx.settings.get<Record<string, string>>('ai.urls'), [id]: clean })
    if (id === 'ollama') this.ctx.settings.set('ai.ollama', true)
    if (moved) {
      for (const tier of ['fast', 'smart'] as const) if (split(this.chosen(tier))?.provider === id) this.ctx.settings.set(`ai.${tier}`, '')
      this.forgetInChat(id)
      this.forgetEfforts(id)
    }
    this.changed()
  }
  setModel(tier: AiTier, model: string): void {
    if (model && !split(model)) throw new AppError('ai_model', 'Unknown provider.')
    this.ctx.settings.set(`ai.${tier}`, model)
    this.changed()
  }
  /** A service being connected takes the kinds of work that no other does. */
  private adopt(id: ProviderId): void {
    const defaults = PROVIDERS[id].models
    if (defaults) for (const tier of ['fast', 'smart'] as const) if (!this.usable(this.chosen(tier))) this.ctx.settings.set(`ai.${tier}`, `${id}/${defaults[tier]}`)
    // without models of its own to offer, the service has not taken over yet
    if (defaults) this.leaveUnusableInChat()
    this.changed()
  }

  async models(id: ProviderId): Promise<AiModel[]> {
    const found = await this.adapter(id, await this.renew(id)).models(AbortSignal.timeout(15_000)).catch((e: unknown) => { throw e instanceof AppError ? this.refusal(id, e) : new AppError('ai_offline', `${PROVIDERS[id].name}: no connection`) })
    // a server with its own models has no defaults to adopt; looking at the list later chooses nothing
    if (found[0] && this.justConnected === id && this.info(id).configured) {
      this.justConnected = null
      const light = id === 'chatgpt' ? found.find((m) => /luna|mini/.test(m.id)) : undefined
      for (const tier of ['fast', 'smart'] as const) if (!this.usable(this.chosen(tier))) this.ctx.settings.set(`ai.${tier}`, `${id}/${(tier === 'fast' && light ? light : found[0]).id}`)
      this.leaveUnusableInChat()
    }
    const own = PROVIDERS[id].ownUrl
    const shown = found.filter((m) => own || !NOT_FOR_TEXT.test(m.id)).map((m) => ({ ...m, name: own ? m.name : named(m), efforts: m.efforts?.filter((e) => this.accepts(id, m.id, e)) ?? this.documented(id, m.id) }))
    this.efforts.set(id, new Map(shown.flatMap((m) => (m.efforts ? [[m.id, m.efforts] as const] : []))))
    this.changed()
    return shown
  }

  async test(id: ProviderId, model?: string): Promise<AiTest> {
    const started = Date.now()
    // as it is really used: the model and the effort chosen for this service, asked for in the same way
    const tier = model ? undefined : (['smart', 'fast'] as const).find((t) => split(this.chosen(t))?.provider === id)
    const picked = split(tier ? this.chosen(tier) : model ? `${id}/${model}` : '')
    let name = picked?.model ?? (this.asksProgram(id)?.tiers ?? PROVIDERS[id].models)?.fast ?? ''
    try {
      // says what is missing, rather than letting the stand-in of a demo answer for this service
      this.adapter(id, await this.renew(id))
      if (!name) name = (await this.models(id))[0]?.id ?? ''
      if (!name) throw new AppError('ai_model', `${PROVIDERS[id].name}: no model found`)
      const reply = await this.complete({ model: withEffort(`${id}/${name}`, picked?.effort ?? null), tier: tier ?? 'fast', maxTokens: 20, signal: AbortSignal.timeout(90_000), messages: [{ role: 'user', content: 'Reply with the single word OK.' }] })
      if (reply.stopped === 'aborted') throw new AppError('ai_offline', `${PROVIDERS[id].name}: no answer in time`)
      return { ok: true, ms: Date.now() - started, model: name, code: null, message: null }
    } catch (e) {
      const known = e instanceof AppError
      return { ok: false, ms: Date.now() - started, model: name, code: known ? e.code : 'internal', message: known ? e.message : null }
    }
  }

  // ---- asking
  limits(opts: { tier?: AiTier; model?: string } = {}): { input: number; most: number } {
    const { window, own } = this.target({ messages: [], ...opts })
    // a third is kept for instructions, tools, thinking and the answer
    return { input: Math.floor(window * 0.65), most: own ? Math.floor(window * FULL) : Infinity }
  }

  async complete(req: AiRequest): Promise<AiReply> {
    const { last: _last, ...reply } = await this.run(req, null)
    return reply
  }

  async json<T>(req: AiRequest & { schema: { parse(v: unknown): T }; jsonSchema: Record<string, unknown>; name: string }): Promise<T> {
    const shape = `Answer with one JSON value and nothing else: no comments, no code fence. It must match this JSON Schema:\n${JSON.stringify(req.jsonSchema)}`
    const messages: AiMessage[] = [...req.messages, { role: 'system', content: shape }]
    // half an object is of no use to show, and a second try would add to it
    const { onText: _unused, ...quiet } = req
    let problem = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      let answer = ''
      try {
        const reply = await this.run({ ...quiet, messages }, { name: req.name, schema: req.jsonSchema })
        if (reply.stopped === 'aborted') throw req.signal?.reason ?? new AppError('ai_stopped', 'Stopped.')
        answer = reply.last
        return req.schema.parse(readJson(answer))
      } catch (e) {
        const retryable = !(e instanceof AppError) ? !req.signal?.aborted && e instanceof Error && (e instanceof SyntaxError || e.name === 'ZodError') : e.code === 'ai_bad_answer'
        // what no longer fits is the wrong answer sent back with the question, not the person's text
        if (attempt && e instanceof AppError && e.code === 'ai_too_long') break
        if (!retryable) throw e
        problem = (e as Error).message.slice(0, 1500)
        if (answer) messages.push({ role: 'assistant', content: answer.slice(0, 20_000) })
        messages.push({ role: 'user', content: `That answer could not be used: ${problem}\nSend the corrected JSON only.` })
      }
    }
    this.ctx.log.warn('answer did not match its schema', { name: req.name })
    throw new AppError('ai_bad_answer', 'The model did not answer in the expected shape.')
  }

  private async run(req: AiRequest, json: { name: string; schema: Record<string, unknown> } | null): Promise<AiReply & { last: string }> {
    const target = this.target(req, await this.renew(split(this.ref(req))?.provider))
    const { window } = target
    const signal = req.signal ?? new AbortController().signal
    const model = `${target.provider}/${target.model}`
    const tools = req.tools ?? []
    let text = '', last = ''
    let gap = false
    let without: NoEffort | null = target.lacks ? 'refused' : null
    /** Told and kept only with an answer: one that failed is asked again by whoever asked, with the effort. */
    const effort = () => {
      if (without === 'refused' && target.provider !== 'fake' && target.effort) this.refusedEffort(target.provider, target.model, target.effort)
      return without ? { withoutEffort: without } : {}
    }
    const onText = (delta: string) => {
      // text written before and after a tool call reads as two paragraphs
      if (gap && text) { text += '\n\n'; req.onText?.('\n\n') }
      gap = false
      text += delta
      req.onText?.(delta)
    }
    const started = Date.now()
    // the person may have asked for CPF, card, phone and e-mail to be kept from the service
    const mask = this.mask()
    const hide = (content: string): string => (mask ? mask.hide(content) : content)
    const restored = mask?.stream(onText)
    try {
      signal.throwIfAborted()
      const system = req.messages.filter((m) => m.role === 'system').map((m) => hide(m.content))
      let used = tokens(system.join('')) + tokens(JSON.stringify(tools.map(({ name, description, input }) => [name, description, input])))
      for (const m of req.messages) if (m.role !== 'system') used += tokens(m.content) + ('images' in m ? (m.images?.length ?? 0) * PICTURE : 0)
      const exchange = target.adapter.start({
        model: target.model, signal, onText: restored?.push ?? onText, json, maxTokens: req.maxTokens ?? null, effort: target.effort ?? (req.tier === 'fast' ? 'low' : 'medium'), picked: !!target.effort, withoutEffort: (why) => { without = why },
        system: (mask ? [...system, MASK_NOTE] : system).join('\n\n'),
        messages: req.messages.filter((m): m is Exclude<AiMessage, { role: 'system' }> => m.role !== 'system').map((m) => ({ ...m, content: hide(m.content) })),
        // a description can name an account or a person
        tools: tools.map(({ name, description, input }) => ({ name, description: hide(description), input })),
      })
      for (let step = 1; ; step++) {
        if (target.own && used > window * FULL) throw new AppError('ai_too_long', `${target.model}: the text is too long for this model`)
        const reply = await exchange.step()
        restored?.end()
        last = mask ? mask.show(reply.text, json !== null) : reply.text
        gap = true
        if (!reply.calls.length || step >= MAX_STEPS) {
          this.ctx.log.info('answered', { model, steps: step, ms: Date.now() - started, chars: text.length })
          return { text: json ? last : text, last, model, stopped: reply.calls.length ? 'length' : reply.stopped, ...effort() }
        }
        const out = step === MAX_STEPS - 1
        // independent look-ups run together, and every call gets an answer
        const results = await Promise.all(reply.calls.map((c) => this.call(tools, mask ? { ...c, input: mask.showAll(c.input) } : c, signal, req)))
        used += tokens(reply.text) + tokens(JSON.stringify(reply.calls))
        // hidden before it is cut: half a number would no longer be recognised as one
        for (const result of results) result.text = hide(result.text)
        const room = shares(results.map((r) => tokens(r.text)), Math.max(0, window * FULL_OF_FINDINGS - used))
        for (const [i, result] of results.entries()) { result.text = fit(result.text, room[i]!); used += tokens(result.text) }
        signal.throwIfAborted()
        if (out) results.at(-1)!.text += '\n\n(No more tool calls are possible. Answer now with what you have.)'
        exchange.answer(results)
      }
    } catch (e) {
      restored?.end()
      if (signal.aborted) return { text, last, model, stopped: 'aborted', ...effort() }
      this.ctx.log.warn('request failed', { model, code: e instanceof AppError ? e.code : 'internal', ms: Date.now() - started })
      throw this.refusal(target.provider, e)
    }
  }

  private mask(): Mask | null {
    let privacy
    try { privacy = this.ctx.use('privacy') } catch { return null }
    return privacy.mask()
  }

  private async call(tools: NonNullable<AiRequest['tools']>, call: ToolCall, signal: AbortSignal, req: AiRequest): Promise<ToolResult> {
    const tool = tools.find((t) => t.name === call.name)
    const fail = (text: string): ToolResult => { req.onTool?.({ name: call.name, input: call.input, state: 'failed' }); return { id: call.id, name: call.name, text, failed: true } }
    if (!tool) return fail('There is no tool with this name.')
    if (call.broken !== undefined) return fail('The arguments were not valid JSON. Try again.')
    req.onTool?.({ name: call.name, input: call.input, state: 'running' })
    try {
      const text = await untilStopped(tool.run(call.input, signal), signal)
      req.onTool?.({ name: call.name, input: call.input, state: 'done' })
      return { id: call.id, name: call.name, text, failed: false }
    } catch (e) {
      return fail(e instanceof Error ? e.message.slice(0, 1000) : 'The tool failed.')
    }
  }

  private adapter(id: ProviderId, token?: string): Adapter {
    const own = this.asksProgram(id)
    if (own) return programAdapter(own, this.programs()[id] ?? [])
    const def = PROVIDERS[id]
    const url = this.url(id)
    if (!url) throw new AppError('ai_not_set', 'Type the address of the server first.')
    if (!safeUrl(url)) throw new AppError('ai_bad_url', 'Use an https address, or http for this computer and the local network.')
    if (this.ctx.fake && !isLoopback(url)) throw new AppError('ai_offline', `${def.name}: no connection in a demo`)
    const key = def.key === 'none' ? null : def.key === 'account' ? token ?? this.stored()?.accessToken ?? null : this.key(id)
    if (def.key === 'required' && !key) throw new AppError('ai_not_set', `${def.name}: no key yet`)
    if (def.key === 'account' && !key) throw new AppError('ai_not_set', `${def.name}: not signed in yet`)
    return def.adapter({ name: def.name, url, key, secret: key, ...(def.headers ? { headers: def.headers } : {}) })
  }
  /**
   * The model a request is for. One that is missing or cannot be used right now is an error, never a reason to ask another service:
   * the person may have chosen it so that their text stays on this computer.
   */
  private ref(req: { tier?: AiTier | undefined; model?: string | undefined }): string {
    const usual = this.chosen(req.tier ?? 'smart')
    if (!req.model) return usual
    // an effort alone is for the usual model
    return cutEffort(req.model).ref ? req.model : cutEffort(usual).ref + req.model
  }
  private target(req: AiRequest, token?: string): Target {
    const ref = this.ref(req)
    const p = split(ref)
    if (p && this.usable(ref)) {
      const own = PROVIDERS[p.provider].ownUrl ? this.ctx.settings.get<number>('ai.localWindow') : null
      // one that is known not to be taken would only have the question refused
      const lacks = !!p.effort && !this.takes(p, p.effort)
      const effort = lacks || req.quick && p.effort && LONG.includes(p.effort) ? null : p.effort
      return { ...p, effort, lacks, adapter: this.adapter(p.provider, token), window: own ?? windowOf(p.provider, p.model), own: own !== null }
    }
    if (this.ctx.fake && !(req.model && split(req.model))) return { provider: 'fake', model: 'demo', effort: null, lacks: false, adapter: fakeAdapter(req.fake), window: FAKE_WINDOW, own: false }
    throw new AppError('ai_not_set', 'Connect an AI provider in the settings first.')
  }
}

/** What a tool found, cut to the room there is. The model is told, so that it does not take a part for the whole. */
function fit(text: string, room: number): string {
  const size = tokens(text), most = Math.min(MAX_TOOL_TEXT, size > room ? Math.floor(text.length * room / size) : text.length)
  if (text.length <= most) return text
  return most < 200 ? '(There is no room to show this. Answer with what you have, and say what you could not look at.)' : `${text.slice(0, most)}\n(cut: ask for a narrower part)`
}
/** Given up on while the service was still answering: the same as giving up in the browser. */
function stillWanted(signal: AbortSignal): void {
  if (signal.aborted) throw new AppError('oauth_cancelled', 'Sign-in was cancelled.')
}
const secretOf = (id: ProviderId): string => `ai.key.${id}`
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : '')
/** Stopping does not wait for a tool that takes no notice of it. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason instanceof Error ? signal.reason : new Error('stopped'))
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
/** What a service lists besides the models that answer in text. A name typed by hand is still taken. */
const NOT_FOR_TEXT = /embed|tts|whisper|transcri|imag|banana|veo-|lyria|moderation|\bocr\b|rerank|safeguard|realtime|-live|video|speech|\basr\b|robotics/
/** Some services list ids only, or names that differ from them by a hyphen. */
function named({ id, name }: { id: string; name: string }): string {
  const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '')
  return plain(id) === plain(name) ? readableModel(id) : name
}
/** Model names contain slashes too, so only the first one separates the provider. */
export function split(chosen: string): { provider: ProviderId; model: string; effort: Effort | null } | null {
  const { ref, effort } = cutEffort(chosen)
  const at = ref.indexOf('/')
  const provider = PROVIDER_IDS.find((p) => p === ref.slice(0, at))
  return provider && at < ref.length - 1 ? { provider, model: ref.slice(at + 1), effort } : null
}

/** Reads the JSON value in an answer, even when the model wrapped it in a sentence or a code fence. */
export function readJson(text: string): unknown {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  try { return JSON.parse(clean) } catch { /* look inside */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(clean)?.[1]
  if (fenced) try { return JSON.parse(fenced) } catch { /* look further */ }
  const start = clean.search(/[{[]/)
  if (start < 0) throw new SyntaxError('no JSON in the answer')
  const end = Math.max(clean.lastIndexOf('}'), clean.lastIndexOf(']'))
  return JSON.parse(clean.slice(start, end + 1))
}
