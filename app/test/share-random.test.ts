/**
 * Sharing under everything that can go wrong at once: answers lost, late or wrong, the app closed halfway, two
 * accounts, a role taken away. After every step, and whenever the server has just done something the app has not
 * heard of, the screen must never say less than what the server serves; once the server answers, all must settle.
 * With programs changing the notes too, what they wrote is never served unless the person saved the link after that.
 */
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { markdownToDoc } from '@shared/doc'
import { notesContract } from '@shared/contracts/notes'
import { shareContract, shareLabel, type NoteShare, type ShareSource, type Visibility } from '@shared/contracts/share'
import notesModule from '@main/modules/notes'
import shareModule from '@main/modules/share'
import { testHost } from './helpers'
import { accept, localServer } from './server'

const PASSWORD = 'test-password-only'
const RANK: Record<string, number> = { private: 0, workspace: 1, public: 2 }
const WHO = ['ana@example.com', 'bia@example.com'] as const
type Who = (typeof WHO)[number]
interface Wish { visibility: Visibility; transcript: boolean; source: ShareSource; people: string[] }
interface Served { id: string; note_id: string; email: string; visibility: Visibility; doc: string; transcript: string | null; people: string | null }

const realFetch = globalThis.fetch
let clean: (() => Promise<void>) | undefined
afterEach(async () => { vi.unstubAllGlobals(); await clean?.(); clean = undefined })

/** Always the same numbers for the same seed, so a failure can be run again. */
function dice(seed: number) {
  let s = seed * 2654435761
  const next = (): number => { s = (s + 0x6d2b79f5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296 }
  return { next, pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! }
}

async function run(seed: number, steps: number, programs = false): Promise<void> {
  const { next, pick } = dice(seed)
  const server = await localServer({ ACAI_TRUST_PROXY: '1' })
  const owner = (await accept(server, server.workspace('Equipe', 'dona@example.com'), 'Dona')).token
  const workspaceId = (await server.api('GET', '/api/v1/me', owner)).workspaces[0].id as string
  for (const email of WHO) await accept(server, (await server.api('POST', `/api/v1/workspaces/${workspaceId}/invites`, owner, { email, role: 'member' })).link, email.split('@')[0]!)
  const members = await server.api<{ id: string; email: string }[]>('GET', `/api/v1/workspaces/${workspaceId}/members`, owner)
  const database = new DatabaseSync(server.file, { readOnly: true })
  let t = testHost([notesModule, shareModule])
  clean = async () => { database.close(); await t.dispose(); await server.close() }

  const story: string[] = []
  const links = () => t.host.ctx('test').use('shareLinks')
  const api = () => t.client(shareContract)
  const notes = () => t.client(notesContract)
  const served = () => database.prepare(`SELECT s.id, s.note_id, u.email, s.visibility, s.doc, s.transcript,
    (SELECT group_concat(p.email) FROM share_people sp JOIN users p ON p.id = sp.user_id WHERE sp.share_id = s.id) AS people FROM shares s JOIN users u ON u.id = s.owner_id`).all() as unknown as Served[]

  /** How many times a program wrote in a note, and for each text of it, how many of those there were when the person last chose it for the link. */
  const written = new Map<string, number>(), seen = new Map<string, number>()
  /** The screen may say more than what is open, never less. */
  function check(): void {
    for (const s of served()) {
      const program = Number(/PROGRAMA (\d+)/.exec(s.doc)?.[1] ?? 0)
      expect(program, `seed ${seed}\n${story.slice(-30).join('\n')}\nserved: ${JSON.stringify(s)}`).toBeLessThanOrEqual(seen.get(`${s.note_id} ${s.doc.includes('RESUMO') ? 'ai' : 'mine'}`) ?? 0)
      const says = links().get(s.note_id)
      const why = `seed ${seed}\n${story.slice(-30).join('\n')}\nserved: ${JSON.stringify(s)}\nscreen: ${JSON.stringify(says)}`
      expect(says, why).not.toBeNull()
      const label = shareLabel(says!), said = RANK[label.replace(/^(maybe|other)\./, '')]
      if (said !== undefined) expect(said, why).toBeGreaterThanOrEqual(RANK[s.visibility]!)
      const entry: Pick<NoteShare, 'visibility'> | undefined = says!.id === s.id ? says! : says!.others.find((o) => o.id === s.id)
      expect(entry, why).toBeDefined()
      expect(RANK[entry!.visibility]!, why).toBeGreaterThanOrEqual(RANK[s.visibility]!)
      if (says!.id !== s.id) continue
      if (s.transcript) expect(says!.transcript, why).toBe(true)
      expect(says!.parts, why).toContain(s.doc.includes('RESUMO') ? 'ai' : 'mine')
      if (says!.visibility === 'private') expect(says!.people, why).toEqual(expect.arrayContaining(s.people?.split(',') ?? []))
    }
  }

  // between the app and the server: what can happen to a request
  let calm = true
  const late: (() => Promise<unknown>)[] = []
  const answer = (status: number, code: string) => new Response(JSON.stringify({ error: { code } }), { status })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    // only the app gives up on a request; the rest are this test's own
    if (!init.signal) return realFetch(url, init)
    const headers = { ...(init.headers as Record<string, string>), 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1` }
    const send = () => realFetch(url, { ...init, headers, signal: null })
    const path = new URL(url).pathname, line = `${init.method} ${path.replace(/^\/api\/v1/, '')}`
    if (calm || path.includes('/auth/') || path === '/api/v1/me') return send()
    const fate = pick(['ok', 'ok', 'ok', 'ok', 'ok', 'lost', 'refused', 'late', 'late', '500 done', '500 not done', '404', 'wrong'])
    story.push(`   ${line}: ${fate}`)
    if (fate === 'refused') throw new TypeError('fetch failed')
    if (fate === 'late') { late.push(send); throw new TypeError('fetch failed') }
    if (fate === '500 not done') return answer(500, 'internal')
    if (fate === '404') return init.method === 'GET' ? answer(500, 'internal') : answer(404, 'not_found')
    const real = await send()
    const text = await real.text()
    check()
    if (fate === 'lost') throw new TypeError('fetch failed')
    if (fate === '500 done') return answer(500, 'internal')
    if (fate === 'wrong') return new Response(init.method === 'PUT' && real.ok ? JSON.stringify({ ...JSON.parse(text), revision: 1, hash: 'mine:other', visibility: 'private' }) : '<html>', { status: 200 })
    return new Response(text || null, { status: real.status })
  })

  await api().connect({ url: server.url })
  const signIn = async (email: Who) => { await api().signIn({ email, password: PASSWORD }); await links().flush() }
  let me: Who | null = 'ana@example.com'
  await signIn(me)

  const ids: string[] = [], texts = new Map<string, number>()
  // what should be there in the end; undefined where something else decided: a refusal, or an admin
  const wishes = new Map<string, Wish | null | undefined>()
  // where an administrator ended a link: the app may say so instead of making another one by itself
  const ended = new Set<string>()
  const key = (id: string, who: Who) => `${id} ${who}`
  const edit = async (id: string, part: 'user' | 'ai') => {
    const n = (texts.get(`${id} ${part}`) ?? 0) + 1
    texts.set(`${id} ${part}`, n)
    if (part === 'user') await notes().setUserDoc({ id, doc: markdownToDoc(`NOTAS ${n}.`) })
    else await notes().setAiDoc({ id, doc: markdownToDoc(`RESUMO ${n}.`) })
  }
  for (let i = 0; i < 2; i++) {
    const { id } = await notes().create({ title: `Nota ${i}` })
    ids.push(id)
    await edit(id, 'user')
    await edit(id, 'ai')
    t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final) VALUES (:s, :id, 'mic', 1000, 2000, 'FALA', 1)", { s: `s${i}`, id })
  }

  const program = (id: string, part: 'user' | 'ai'): void => {
    const n = (written.get(id) ?? 0) + 1, notes = t.host.ctx('test').use('notes'), field = part === 'user' ? 'userDoc' : 'aiDoc'
    written.set(id, n)
    story.push(`program ${n} in ${ids.indexOf(id)} ${part}`)
    notes.byProgram(id, () => notes.update(id, { [field]: markdownToDoc(`${part === 'user' ? 'NOTAS' : 'RESUMO'} PROGRAMA ${n}.`) }))
  }
  const undo = (id: string): void => {
    story.push(`undo in ${ids.indexOf(id)}`)
    t.host.ctx('test').use('notes').update(id, { userDoc: markdownToDoc(`NOTAS ${texts.get(`${id} user`)}.`), aiDoc: markdownToDoc(`RESUMO ${texts.get(`${id} ai`)}.`) })
  }
  const save = async (id: string): Promise<void> => {
    if (!me) return
    const who = me, visibility = pick(['private', 'workspace', 'public'] as const)
    const wish: Wish = { visibility, transcript: next() < 0.3, source: pick(['ai', 'mine'] as const), people: visibility === 'private' && next() < 0.5 ? [WHO.find((w) => w !== who)!] : [] }
    story.push(`save ${ids.indexOf(id)} ${who} ${JSON.stringify(wish)}`)
    wishes.set(key(id, who), wish)
    // notes that the page shows, or that were chosen already, and that a program changed since are not chosen again by saving who may open it
    const row = t.host.db.all<{ known: string; source: string; program: number }>('SELECT known, source, program FROM share_links WHERE note_id = :id AND account = :who AND revoke <> 1 AND known <> \'\'', { id, who })
      .find((r) => r.program & 1 && [r.source, (JSON.parse(r.known) as { source: string }).source].includes(wish.source))
    if (!row) seen.set(`${id} ${wish.source}`, written.get(id) ?? 0)
    await api().save({ noteId: id, workspaceId, ...wish }).catch((e: { code: string }) => {
      story.push(`   refused: ${e.code}`)
      // of several asked for at once, any may be the one refused
      if (e.code !== 'server_sign_in' && wishes.get(key(id, who))) wishes.set(key(id, who), undefined)
    })
  }
  const stop = async (id: string): Promise<void> => {
    story.push(`stop ${ids.indexOf(id)}`)
    for (const who of WHO) wishes.set(key(id, who), null)
    await api().remove({ noteId: id })
  }
  const deliver = async (): Promise<void> => {
    story.push(`deliver ${late.length} late`)
    for (const send of late.splice(0)) { await send(); check() }
  }
  const reopen = async (halfway: Promise<unknown>[]): Promise<void> => {
    story.push('restart')
    await t.host.stop()
    await Promise.allSettled(halfway)
    t = testHost([notesModule, shareModule], { dir: t.dir })
  }
  const role = (who: Who, value: 'member' | 'viewer') => server.api('PATCH', `/api/v1/workspaces/${workspaceId}/members/${members.find((m) => m.email === who)!.id}`, owner, { role: value })

  /** The person heard that something was refused: whatever they had asked for is no longer sure. */
  const told = (): void => {
    if (t.sent.some((m) => m.channel === 'share:refused')) { t.sent.length = 0; for (const k of wishes.keys()) if (wishes.get(k)) wishes.set(k, undefined) }
  }

  calm = false
  for (let i = 0; i < steps; i++) {
    const id = pick(ids)
    const what = pick(['save', 'save', 'save', 'save', 'stop', 'stop', 'edit', 'edit', 'both', 'both', 'late', 'late', 'flush', 'flush', 'restart', 'account', 'ended', 'trash', 'role', ...(programs ? ['program', 'program', 'program', 'halfway', 'halfway', 'undo'] : [])])
    if (what === 'save') await save(id)
    else if (what === 'stop') await stop(id)
    else if (what === 'edit') { story.push(`edit ${ids.indexOf(id)}`); await edit(id, pick(['user', 'ai'] as const)); await links().update(id) }
    // asked for in quick succession, without waiting
    else if (what === 'both') await Promise.all(Array.from({ length: 3 }, () => (next() < 0.6 ? save(id) : stop(id))))
    else if (what === 'program') { program(id, pick(['user', 'ai'] as const)); await links().update(id) }
    else if (what === 'undo') { undo(id); await links().update(id) }
    // while something the person did is on its way
    else if (what === 'halfway') { const way = next() < 0.5 ? save(id) : edit(id, 'user').then(() => links().update(id)); await new Promise((r) => setTimeout(r, Math.floor(next() * 8))); program(id, pick(['user', 'ai'] as const)); await way; await links().update(id) }
    else if (what === 'late') await deliver()
    else if (what === 'flush') { story.push('flush'); await links().flush() }
    else if (what === 'restart') { const halfway = [save(id)]; for (let n = Math.floor(next() * 4); n > 0; n--) await new Promise((r) => setTimeout(r, 3)); await reopen(halfway) }
    else if (what === 'account') {
      me = pick([...WHO, null])
      story.push(`account ${me}`)
      if (me) await signIn(me); else await api().signOut()
    } else if (what === 'ended') {
      const s = served()[0]
      if (s) { story.push(`ended by an admin: ${s.id}`); ended.add(key(s.note_id, s.email as Who)); wishes.set(key(s.note_id, s.email as Who), undefined); await server.api('DELETE', `/api/v1/shares/${s.id}`, owner) }
    } else if (what === 'trash') {
      story.push(`trash ${ids.indexOf(id)}`)
      for (const who of WHO) wishes.set(key(id, who), null)
      await notes().trash({ ids: [id] })
      await links().flush()
      check()
      await notes().restore({ ids: [id] })
    } else if (what === 'role') { const value = pick(['member', 'viewer'] as const); story.push(`role ${value}`); await role(WHO[1], value) }
    told()
    check()
  }
  // what the last step left under way may still be refused
  await links().flush()
  told()

  // the server answers again: everything asked for is there, and nothing else, whenever the late ones arrive
  calm = true
  await role(WHO[1], 'member')
  for (const round of [1, 2]) {
    story.push(`settling ${round}`)
    for (const who of WHO) { await signIn(who); check() }
    await deliver()
    if (t.sent.some((m) => m.channel === 'share:refused' && (m.payload as { code: string }).code === 'server_share_ended')) for (const k of ended) if (wishes.get(k)) wishes.set(k, undefined)
    if (round === 2) continue
    // what a program changed waits for the person, who says so now
    for (const [k, wish] of wishes) {
      const [id, who] = k.split(' ') as [string, Who]
      if (!wish || !written.has(id)) continue
      await signIn(who)
      check()
      seen.set(`${id} ${wish.source}`, written.get(id)!)
      story.push(`send ${ids.indexOf(id)} ${who}`)
      await api().save({ noteId: id, workspaceId, ...wish, text: true })
      check()
      const part = wish.source === 'ai' ? 'aiDoc' : 'userDoc', says = links().get(id)!
      expect(says, story.slice(-30).join('\n')).toMatchObject({ older: false, byProgram: false, stale: false })
      expect(served().find((s) => s.id === says.id)!.doc, story.slice(-30).join('\n')).toBe(JSON.stringify((await notes().get({ id }))[part]))
    }
  }
  const left = served(), why = `seed ${seed}\n${story.slice(-60).join('\n')}\n${JSON.stringify(left, null, 1)}`
  for (const [k, wish] of wishes) {
    const [id, who] = k.split(' ') as [string, Who]
    const found = left.filter((s) => s.note_id === id && s.email === who)
    if (wish === undefined) continue
    expect(found.length, `${k}\n${why}`).toBe(wish ? 1 : 0)
    if (!wish) continue
    // one made again after an end has no transcript until it is asked for
    const transcript = wish.transcript && !(ended.has(k) && !found[0]!.transcript)
    expect({ visibility: found[0]!.visibility, transcript: !!found[0]!.transcript }, why).toEqual({ visibility: wish.visibility, transcript })
    if (!written.has(id)) expect(found[0]!.doc, why).toContain(wish.source === 'ai' ? `RESUMO ${texts.get(`${id} ai`)}.` : `NOTAS ${texts.get(`${id} user`)}.`)
  }
  for (const who of WHO) {
    await signIn(who)
    for (const id of ids) {
      const says = links().get(id)
      if (says) expect({ confirmed: says.confirmed, pendingRemoval: says.pendingRemoval, stale: says.stale }, `${JSON.stringify(says)}\n${why}`).toEqual({ confirmed: true, pendingRemoval: false, stale: false })
      expect(says ? 1 + says.others.length : 0, why).toBe(served().filter((s) => s.note_id === id).length)
    }
  }
  expect(links().waiting()).toBe(0)
}

// more of them, when looking for trouble: ACAI_SHARE_SEEDS=200 npx vitest run test/share-random.test.ts
const SEEDS = Number(process.env.ACAI_SHARE_SEEDS ?? 6), FIRST = Number(process.env.ACAI_SHARE_FIRST ?? 1)
// one that found something is always run again
const FOUND = process.env.ACAI_SHARE_SEEDS || process.env.ACAI_SHARE_FIRST ? [] : [31]
it.each([...Array.from({ length: SEEDS }, (_, i) => FIRST + i), ...FOUND])('never says less than what is open, and settles (%i)', { timeout: 60_000 }, (seed) => run(seed, 60))
it.each([...Array.from({ length: SEEDS }, (_, i) => FIRST + i), ...FOUND])('never sends by itself what a program wrote (%i)', { timeout: 60_000 }, (seed) => run(seed, 60, true))
