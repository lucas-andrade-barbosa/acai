import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sweep } from '../src/policy.ts'
import type { Doc, Share, SignedIn } from '../src/protocol.ts'
import { MIGRATIONS } from '../src/schema.ts'
import { PASSWORD, testServer, type TestServer } from './helpers.ts'

let s: TestServer
let ws: string
let owner: SignedIn, ana: SignedIn, bia: SignedIn, viewer: SignedIn, outsider: SignedIn

beforeEach(async () => {
  s = await testServer()
  const made = await s.workspace('Acme', 'dono@example.com')
  ws = made.id
  owner = made.owner
  ana = await s.join(ws, 'ana@example.com', 'member')
  bia = await s.join(ws, 'bia@example.com', 'member')
  viewer = await s.join(ws, 'vera@example.com', 'viewer')
  outsider = (await s.workspace('Beta', 'out@example.com')).owner
})
afterEach(() => s.close())

const doc = (text: string): Doc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const share = async (who: SignedIn, extra: Record<string, unknown> = {}): Promise<Share> => {
  const r = await s.api<Share>('POST', `/api/v1/workspaces/${ws}/shares`, who.token, { noteId: 'note-1', title: 'Planejamento', doc: doc('Orçamento aprovado'), visibility: 'private', ...extra })
  expect(r.status).toBe(201)
  return r.body
}
const path = (sh: Share) => new URL(sh.url).pathname

/** What the link shows to this browser: the page's status. */
const opens = async (sh: Share, email?: string): Promise<number> => {
  const b = s.browser()
  if (email) expect((await b.post('/login', { email, password: PASSWORD })).status).toBe(303)
  return (await b.get(path(sh))).status
}

describe('share links', () => {
  it('private: only the owner and the people named', async () => {
    const sh = await share(ana, { people: ['BIA@example.com'] })
    expect([await opens(sh), await opens(sh, 'ana@example.com'), await opens(sh, 'bia@example.com')]).toEqual([303, 200, 200])
    expect([await opens(sh, 'vera@example.com'), await opens(sh, 'dono@example.com'), await opens(sh, 'out@example.com')]).toEqual([404, 404, 404])
    expect((await s.api('GET', `/api/v1/shares/${sh.id}`, viewer.token)).status).toBe(404)
    expect((await s.api('GET', `/api/v1/shares/${sh.id}`, bia.token)).body.doc).toEqual(doc('Orçamento aprovado'))
    expect((await s.api('GET', '/api/v1/shared-with-me', bia.token)).body.map((i: { title: string }) => i.title)).toEqual(['Planejamento'])
    expect((await s.api('GET', '/api/v1/shared-with-me', viewer.token)).body).toEqual([])
  })

  it('workspace: members only; public: anyone', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    expect([await opens(sh), await opens(sh, 'vera@example.com'), await opens(sh, 'out@example.com')]).toEqual([303, 200, 404])
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { visibility: 'public' })
    expect([await opens(sh), await opens(sh, 'out@example.com')]).toEqual([200, 200])
    // the same link follows the visibility back down
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { visibility: 'private' })
    expect([await opens(sh), await opens(sh, 'vera@example.com')]).toEqual([303, 404])
  })

  it('answers an unknown link like one that needs signing in', async () => {
    const sh = await share(ana)
    const known = await s.send(path(sh)), unknown = await s.send('/s/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    expect([known.status, unknown.status]).toEqual([303, 303])
  })

  it('leaves the transcript out unless asked, and can take it back', async () => {
    const sh = await share(ana, { visibility: 'public' })
    expect(sh.hasTranscript).toBe(false)
    const line = { speaker: 'Ana', startMs: 65_000, text: 'fechamos em março' }
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { transcript: [line] })
    expect((await s.send(path(sh))).text).toContain('<time>01:05</time>')
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { transcript: null })
    expect((await s.send(path(sh))).text).not.toContain('março')
  })

  it('updates in place, expires and can be revoked', async () => {
    const sh = await share(ana, { visibility: 'public' })
    const again = await share(ana, { visibility: 'public', doc: doc('Orçamento revisto') })
    expect([again.id, again.url]).toEqual([sh.id, sh.url])
    expect((await s.send(path(sh))).text).toContain('Orçamento revisto')

    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { expiresAt: Date.now() - 1000 })
    expect((await s.send(path(sh))).status).not.toBe(200)
    expect((await s.send(path(sh))).text).not.toContain('revisto')
    expect((await s.api('GET', `/api/v1/shares/${sh.id}`, ana.token)).status).toBe(404)
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { expiresAt: Date.now() + 60_000 })
    expect((await s.send(path(sh))).status).toBe(200)

    expect((await s.api('DELETE', `/api/v1/shares/${sh.id}`, ana.token)).status).toBe(204)
    expect((await s.send(path(sh))).text).not.toContain('revisto')
    expect(await opens(sh, 'ana@example.com')).toBe(404)
    expect(s.app.db.all('SELECT * FROM shares')).toEqual([])
  })

  it('is changed only by its owner, and revoked by the owner or an admin', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    for (const who of [bia, viewer, owner, outsider]) expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, who.token, { title: 'x' })).status).toBe(404)
    for (const who of [bia, viewer, outsider]) expect((await s.api('DELETE', `/api/v1/shares/${sh.id}`, who.token)).status).toBe(404)
    expect((await s.api('DELETE', `/api/v1/shares/${sh.id}`, owner.token)).status).toBe(204)
  })

  it('cannot be made by viewers or outsiders, nor name outsiders', async () => {
    const body = { noteId: 'n', title: 't', doc: doc('x'), visibility: 'public' }
    expect((await s.api('POST', `/api/v1/workspaces/${ws}/shares`, viewer.token, body)).status).toBe(403)
    expect((await s.api('POST', `/api/v1/workspaces/${ws}/shares`, outsider.token, body)).status).toBe(404)
    expect((await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { ...body, people: ['out@example.com'] })).body.error.code).toBe('not_a_member')
    expect(s.app.db.all('SELECT * FROM shares')).toEqual([])
  })

  it('dies with its owner\'s membership', async () => {
    const sh = await share(ana, { visibility: 'public' })
    await share(bia, { people: ['ana@example.com'] })
    await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${ana.user.id}`, owner.token)
    expect((await s.send(path(sh))).text).not.toContain('Orçamento')
    expect(s.app.db.all('SELECT * FROM share_people')).toEqual([])
    expect((await s.api('GET', '/api/v1/shared-with-me', ana.token)).body).toEqual([])
  })
})

describe('note content on the web page', () => {
  it('never becomes markup or a script link', async () => {
    const link = (href: string, text: string) => ({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] })
    const hostile: Doc = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }, link('javascript:alert(2)', 'um'), link('data:text/html,<script>x</script>', 'dois'), link('https://example.com/"><img src=x onerror=1>', 'tres')] },
      { type: '<script>', content: [{ type: 'text', text: 'desconhecido' }] },
      { type: 'heading', attrs: { level: '1"><script>' }, content: [{ type: 'text', text: 'titulo' }] },
    ] }
    const sh = await share(ana, { visibility: 'public', title: '</title><script>alert(3)</script>', doc: hostile, transcript: [{ speaker: '<b>eu</b>', startMs: 0, text: '<iframe>' }] })
    const html = (await s.send(path(sh))).text
    expect(html).not.toMatch(/<script|<img|<iframe|<b>eu|javascript:|data:text/i)
    expect(html).toContain('desconhecido')
    expect(html).toContain('href="https://example.com/%22%3E%3Cimg%20src=x%20onerror=1%3E"')
    expect(html).toContain('rel="noopener noreferrer nofollow ugc"')
  })

  it('is refused when it is not a document', async () => {
    let deep: unknown = { type: 'paragraph' }
    for (let i = 0; i < 100; i++) deep = { type: 'blockquote', content: [deep] }
    for (const bad of [{ type: 'paragraph' }, { type: 'doc', content: 'x' }, { type: 'doc', content: [deep] }, { type: 'doc', content: [{ type: 'text', text: 1 }] }, null]) {
      const r = await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { noteId: 'n', title: 't', doc: bad, visibility: 'public' })
      expect(r.status).toBe(400)
    }
  })

  it('is read in Portuguese or English', async () => {
    const sh = await share(ana, { visibility: 'public', meetingAt: Date.UTC(2026, 2, 3, 2, 0), timeZone: 'America/Sao_Paulo' })
    expect((await s.send(`${path(sh)}?lang=pt-BR`)).text).toContain('2 de março de 2026')
    expect((await s.send(`${path(sh)}?lang=en`)).text).toMatch(/March 2, 2026[\s\S]*Shared by <bdi>ana<\/bdi>/)
  })
})

describe('workspace rules', () => {
  const rules = { publicLinks: true, transcripts: true, maxExpiryDays: null as number | null, retentionDays: null as number | null }

  it('take back what was shared more openly', async () => {
    const sh = await share(ana, { visibility: 'public', transcript: [{ speaker: null, startMs: 0, text: 'segredo' }] })
    expect((await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, ana.token, rules)).status).toBe(403)
    await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, owner.token, { publicLinks: false, transcripts: false, maxExpiryDays: 7, retentionDays: null })
    expect((await s.send(path(sh))).status).toBe(303)
    const [now] = (await s.api<Share[]>('GET', '/api/v1/shares', ana.token)).body
    expect(now).toMatchObject({ visibility: 'private', hasTranscript: false })
    expect(now!.expiresAt!).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000)
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { visibility: 'public' })).body.error.code).toBe('public_links_off')
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { transcript: [] })).body.error.code).toBe('transcripts_off')
    expect((await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { expiresAt: null })).body.expiresAt).toBeGreaterThan(Date.now())
  })

  it('delete shares left untouched past retention', async () => {
    await share(ana)
    await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, owner.token, { ...rules, retentionDays: 30 })
    expect(sweep(s.app)).toBe(0)
    expect(sweep(s.app, Date.now() + 31 * 86_400_000)).toBe(1)
  })
})

describe('what a list reads', () => {
  it('never loads note bodies or transcripts', async () => {
    await share(ana, { visibility: 'workspace', transcript: [{ speaker: null, startMs: 0, text: 'longa' }] })
    const rows: object[] = []
    const all = s.app.db.all.bind(s.app.db)
    s.app.db.all = ((sql: string, params?: any) => { const found = all(sql, params); rows.push(...found as object[]); return found }) as typeof s.app.db.all
    const mine = await s.api<Share[]>('GET', '/api/v1/shares', ana.token)
    await s.api('GET', '/api/v1/shared-with-me', bia.token)
    s.app.db.all = all
    expect(mine.body[0]!.hasTranscript).toBe(true)
    expect(rows.filter((r) => 'doc' in r || 'transcript' in r)).toEqual([])
  })

  it('bounds how much one person can keep, and lets them shrink it', async () => {
    s.app.config.shareQuotaBytes = 3000
    const big = await share(ana, { doc: doc('a'.repeat(2000)) })
    const post = (who: SignedIn, noteId: string) => s.api('POST', `/api/v1/workspaces/${ws}/shares`, who.token, { noteId, title: 't', doc: doc('b'.repeat(2000)), visibility: 'private' })
    expect((await post(ana, 'note-2')).body.error.code).toBe('quota_full')
    expect((await post(bia, 'note-2')).status).toBe(201)
    expect((await s.api('PUT', `/api/v1/shares/${big.id}`, ana.token, { doc: doc('a'.repeat(4000)) })).status).toBe(413)
    s.app.config.shareQuotaBytes = 100
    expect((await s.api('PUT', `/api/v1/shares/${big.id}`, ana.token, { doc: doc('menor') })).status).toBe(200)
  })
})

describe('who can read what', () => {
  const rules = { publicLinks: true, transcripts: true, maxExpiryDays: null as number | null, retentionDays: null as number | null }
  const setRules = async (change: Partial<typeof rules>) => expect((await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, owner.token, { ...rules, ...change })).status).toBe(204)
  const demote = async (who: SignedIn) => expect((await s.api('PATCH', `/api/v1/workspaces/${ws}/members/${who.user.id}`, owner.token, { role: 'viewer' })).status).toBeLessThan(300)
  const body = { noteId: 'note-1', title: 't', doc: doc('x'), visibility: 'private' }
  const post = (extra: Record<string, unknown>) => s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { ...body, ...extra })

  it('applies the workspace rules to new shares', async () => {
    await setRules({ publicLinks: false, transcripts: false, maxExpiryDays: 7 })
    expect((await post({ visibility: 'public' })).body.error.code).toBe('public_links_off')
    expect((await post({ transcript: [{ speaker: null, startMs: 0, text: 'x' }] })).body.error.code).toBe('transcripts_off')
    const made = await post({})
    expect(made.body.expiresAt).toBeGreaterThan(Date.now())
    expect(made.body.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000)
  })

  it('drops expired shares from "shared with me"', async () => {
    const sh = await share(ana, { visibility: 'workspace' })
    expect((await s.api('GET', '/api/v1/shared-with-me', bia.token)).body).toHaveLength(1)
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { expiresAt: Date.now() - 1000 })
    expect((await s.api('GET', '/api/v1/shared-with-me', bia.token)).body).toEqual([])
  })

  it('lets someone demoted to viewer only take back', async () => {
    const sh = await share(ana, { visibility: 'public', transcript: [{ speaker: null, startMs: 0, text: 'x' }] })
    await demote(ana)
    const put = (change: Record<string, unknown>) => s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, change)
    for (const change of [{ title: 'novo' }, { doc: doc('novo') }, { visibility: 'workspace' }, { people: ['bia@example.com'] }, { expiresAt: Date.now() + 1e9 }, { visibility: 'private', title: 'novo' }])
      expect((await put(change)).status).toBe(403)
    expect((await put({ visibility: 'private', transcript: null })).body).toMatchObject({ visibility: 'private', hasTranscript: false })
    expect((await s.send(path(sh))).status).toBe(303)
  })

  it('shows the rules only to members', async () => {
    expect((await s.api('GET', `/api/v1/workspaces/${ws}/policy`, viewer.token)).status).toBe(200)
    expect((await s.api('GET', `/api/v1/workspaces/${ws}/policy`, outsider.token)).status).toBe(404)
  })

  it('never answers a new share with a link that is already dead', async () => {
    const soon = Date.now() + 60_000
    const first = (await post({ visibility: 'public', expiresAt: soon })).body
    s.app.db.run('UPDATE shares SET expires_at = :past', { past: Date.now() - 1 })
    const again = await post({ visibility: 'public' })
    expect([again.status, again.body.error.code]).toEqual([409, 'share_expired'])
    expect((await post({ visibility: 'public', expiresAt: Date.now() - 1 })).status).toBe(409)
    const renewed = await post({ visibility: 'public', expiresAt: Date.now() + 60_000 })
    expect(renewed.status).toBe(201)
    expect(renewed.body.url).toBe(first.url)
    expect((await s.send(new URL(renewed.body.url).pathname)).status).toBe(200)
  })

  it('bounds the text and the number of nodes of a document', async () => {
    const text = (length: number) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(length) }] }] })
    // the paragraphs and the document itself are nodes too
    const many = (count: number) => ({ type: 'doc', content: Array.from({ length: count - 1 }, () => ({ type: 'paragraph' })) })
    for (const [doc, status] of [[text(1_000_000), 201], [text(1_000_001), 400], [many(20_000), 201], [many(20_001), 400]] as const)
      expect((await post({ doc })).status).toBe(status)
  })

  it('keeps an expiry that a new upload does not mention', async () => {
    const until = Date.now() + 3 * 86_400_000
    expect((await post({ expiresAt: until })).body.expiresAt).toBe(until)
    expect((await post({})).body.expiresAt).toBe(until)
    await setRules({ maxExpiryDays: 7 })
    expect((await post({})).body.expiresAt).toBe(until)
    expect((await post({ expiresAt: null })).body.expiresAt).toBeGreaterThan(until)
  })

  it('stores only the fields and attributes the editor writes', async () => {
    const sent = { type: 'doc', hidden: 'h1', content: [
      { type: 'paragraph', secret: 'h2', attrs: { note: 'h3' }, content: [{ type: 'text', text: 'visível', extra: 'h4', marks: [{ type: 'bold', attrs: { x: 'h5' }, y: 'h6' }] }] },
      { type: 'constructor', attrs: { src: 'h7' } },
      { type: 'tableCell', attrs: { colwidth: [120], colspan: 2, other: 'h8' } },
    ] }
    const sh = await share(ana, { doc: sent })
    expect((await s.api('GET', `/api/v1/shares/${sh.id}`, ana.token)).body.doc).toEqual({ type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'visível', marks: [{ type: 'bold' }] }] },
      { type: 'constructor' },
      { type: 'tableCell', attrs: { colwidth: [120], colspan: 2 } },
    ] })
  })

  it('keeps highlighted text and the size of an image, and shows the highlight', async () => {
    const rich = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'até <sexta>', marks: [{ type: 'highlight', attrs: { onclick: 'x' } }] }] },
      { type: 'image', attrs: { src: 'acai-file://attachment/1', alt: 'quadro', width: 300 } },
    ] }
    const sh = await share(ana, { visibility: 'public', doc: rich })
    const stored = (await s.api('GET', `/api/v1/shares/${sh.id}`, ana.token)).body.doc
    expect(stored.content[0].content[0].marks).toEqual([{ type: 'highlight' }])
    expect(stored.content[1].attrs.width).toBe(300)
    expect((await s.send(`${path(sh)}?lang=en`)).text).toContain('<p><mark>até &lt;sexta&gt;</mark></p>')
  })

  it('keeps the words of a link into the app, never which note or person it leads to', async () => {
    const inside = (text: string, href: string) => ({ type: 'text', text, marks: [{ type: 'bold' }, { type: 'link', attrs: { href } }] })
    const rich = { type: 'doc', content: [{ type: 'paragraph', content: [inside('Ana Lima', 'acai:/person/p-1'), inside(' e a obra', 'ACAI:/note/n-1'), inside(' no site', 'https://exemplo.test/')] }] }
    const sh = await share(ana, { visibility: 'public', doc: rich })
    const stored = JSON.stringify((await s.api('GET', `/api/v1/shares/${sh.id}`, ana.token)).body.doc)
    expect(stored).toContain('Ana Lima')
    expect(stored).toContain('https://exemplo.test/')
    expect(stored).not.toMatch(/acai:|p-1|n-1/i)
    expect((await s.send(`${path(sh)}?lang=en`)).text).toContain('<strong>Ana Lima</strong>')
  })

  it('shows tables as tables and says where an image was', async () => {
    const cell = (type: string, text: string) => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: [120] }, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
    const rich = { type: 'doc', content: [
      { type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Item'), cell('tableCell', 'Prazo')] }] },
      { type: 'image', attrs: { src: 'acai-file://attachment/1', alt: 'quadro <b>' } },
      { type: 'image', attrs: { src: 'https://tracker.example/x.png', alt: null } },
      { type: 'tableCell', attrs: { colspan: '1"><script>', rowspan: 9999 } },
    ] }
    const sh = await share(ana, { visibility: 'public', doc: rich })
    const page = (await s.send(`${path(sh)}?lang=en`)).text
    expect(page).toMatch(/<table><tbody><tr><th colspan="1" rowspan="1"><p>Item<\/p><\/th><td/)
    expect(page).toContain('[Image: quadro &lt;b&gt;]')
    expect(page).toContain('[Image not included in the share]')
    expect(page).toContain('<td colspan="1" rowspan="100">')
    expect(page).not.toMatch(/<img|<script|tracker\.example|acai-file/)
  })
})

describe('removed text', () => {
  const MARK = 'marca-9f3c2a'
  /** Whether the text is still anywhere in the database file or its log. */
  const onDisk = () => ['', '-wal'].some((end) => existsSync(join(s.dir, `test.sqlite${end}`)) && readFileSync(join(s.dir, `test.sqlite${end}`)).includes(MARK))
  const line = [{ speaker: null, startMs: 0, text: MARK }]
  const make = async (extra: Record<string, unknown> = {}) => {
    const sh = await share(ana, { visibility: 'public', doc: doc(MARK), ...extra })
    expect(onDisk()).toBe(true)
    return sh
  }

  it('is gone after a revocation', async () => {
    const sh = await make()
    await s.api('DELETE', `/api/v1/shares/${sh.id}`, ana.token)
    expect(onDisk()).toBe(false)
  })

  it('is gone after it is replaced or the transcript taken back', async () => {
    const sh = await make({ transcript: line })
    await s.api('PUT', `/api/v1/shares/${sh.id}`, ana.token, { doc: doc('limpo'), transcript: null })
    expect(onDisk()).toBe(false)
    await make()
    await share(ana, { doc: doc('limpo outra vez') })
    expect(onDisk()).toBe(false)
  })

  it('is gone after a rule, a removed member or the sweep', async () => {
    await make({ doc: doc('limpo'), transcript: line })
    await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, owner.token, { publicLinks: true, transcripts: false, maxExpiryDays: null, retentionDays: null })
    expect(onDisk()).toBe(false)
    await make()
    await s.api('DELETE', `/api/v1/workspaces/${ws}/members/${ana.user.id}`, owner.token)
    expect(onDisk()).toBe(false)
    const again = await share(bia, { doc: doc(MARK) })
    await s.api('PUT', `/api/v1/shares/${again.id}`, bia.token, { expiresAt: Date.now() - 40 * 86_400_000 })
    expect(onDisk()).toBe(true)
    expect(sweep(s.app)).toBe(1)
    expect(onDisk()).toBe(false)
  })
})

describe('a share whose id the app picked', () => {
  const id = '7d5f2c1e-9a43-4b1a-8c55-0f3b8f6f2a10'
  const put = (who: SignedIn, revision: number, base: number, extra: Record<string, unknown> = {}, shareId = id) =>
    s.api<Share & { error?: { code: string } }>('PUT', `/api/v1/workspaces/${ws}/shares/${shareId}`, who.token, { noteId: 'note-1', title: 'Planejamento', doc: doc('Orçamento'), visibility: 'public', revision, base, hash: `mark-${revision}`, ...extra })
  const change = (who: SignedIn, revision: number, base: number, extra: Record<string, unknown>) =>
    s.api<Share & { error?: { code: string } }>('PUT', `/api/v1/shares/${id}`, who.token, { revision, base, hash: `mark-${revision}`, ...extra })
  const said = (r: { status: number; body: { error?: { code: string } } }) => [r.status, r.body.error?.code]

  it('is made once however often it is asked for', async () => {
    const first = await put(ana, 1, 0), again = await put(ana, 1, 0)
    expect(first.body).toMatchObject({ id, revision: 1, hash: 'mark-1', visibility: 'public' })
    expect(again.body).toEqual(first.body)
    expect((await s.api<Share[]>('GET', '/api/v1/shares', ana.token)).body).toEqual([first.body])
  })

  it('takes changes in order, and refuses one that comes late', async () => {
    await put(ana, 1, 0)
    expect((await change(ana, 3, 1, { visibility: 'private' })).body).toMatchObject({ revision: 3, hash: 'mark-3', visibility: 'private' })
    expect(said(await change(ana, 2, 1, { visibility: 'public' }))).toEqual([409, 'share_changed'])
    expect(said(await put(ana, 1, 0))).toEqual([409, 'share_changed'])
    // another computer with the same number, for something else
    expect(said(await change(ana, 3, 1, { visibility: 'public', hash: 'other' }))).toEqual([409, 'share_changed'])
    expect((await s.api<Share[]>('GET', '/api/v1/shares', ana.token)).body).toMatchObject([{ revision: 3, visibility: 'private' }])
    // a change without a number moves it on too
    await s.api('PUT', `/api/v1/shares/${id}`, ana.token, { title: 'Outro' })
    expect(said(await change(ana, 4, 3, { visibility: 'public' }))).toEqual([409, 'share_changed'])
  })

  it('never comes back once revoked, even when the request to make it arrives after', async () => {
    expect(said(await s.api('DELETE', `/api/v1/shares/${id}`, ana.token))).toEqual([404, 'share_ended'])
    expect(said(await put(ana, 1, 0))).toEqual([410, 'share_ended'])
    const second = id.replace('7d', '8d')
    await put(ana, 1, 0, {}, second)
    await s.api('DELETE', `/api/v1/shares/${second}`, owner.token)
    expect(said(await put(ana, 1, 0, {}, second))).toEqual([410, 'share_ended'])
    expect(s.app.db.all('SELECT * FROM shares')).toEqual([])
    // remembered for its owner alone, and not forever
    expect((await put(bia, 1, 0)).status).toBe(200)
    sweep(s.app, Date.now() + 31 * 86_400_000)
    expect(s.app.db.all('SELECT * FROM ended_shares')).toEqual([])
  })

  it('belongs to one note of one person', async () => {
    await put(ana, 1, 0)
    expect(said(await put(bia, 1, 0))).toEqual([409, 'share_id_taken'])
    expect(said(await put(ana, 1, 0, { noteId: 'note-2' }))).toEqual([409, 'share_id_taken'])
    expect(said(await put(ana, 1, 0, {}, id.replace('7d', '8d')))).toEqual([409, 'share_exists'])
    expect((await put(ana, 1, 0, {}, 'not-an-id')).status).toBe(400)
    expect((await put(viewer, 1, 0, { noteId: 'note-3' }, id.replace('7d', '9d'))).status).toBe(403)
    expect((await put(outsider, 1, 0, { noteId: 'note-3' }, id.replace('7d', '9d'))).status).toBe(404)
  })

  it('keeps the large text last in the table, and what older shares held', () => {
    const db = new DatabaseSync(':memory:')
    for (const m of MIGRATIONS.filter((m) => m.id < '004')) db.exec(m.sql)
    // servers that run already made the table like this, and a migration that has run is not changed afterwards
    expect((db.prepare('PRAGMA table_info(shares)').all() as { name: string }[]).map((c) => c.name).join())
      .toBe('id,token,workspace_id,owner_id,note_id,title,doc,transcript,meeting_at,time_zone,visibility,expires_at,created_at,updated_at')
    db.exec(`INSERT INTO users (id, email, name, created_at) VALUES ('u', 'a@example.com', 'A', 1); INSERT INTO workspaces (id, name, created_at) VALUES ('w', 'W', 1);
      INSERT INTO shares (id, token, workspace_id, owner_id, note_id, title, visibility, created_at, updated_at, doc, transcript) VALUES ('s', 't', 'w', 'u', 'n', 'T', 'public', 1, 1, '{"a":1}', '[]')`)
    for (const m of MIGRATIONS.filter((m) => m.id >= '004')) db.exec(m.sql)
    expect((db.prepare('PRAGMA table_info(shares)').all() as { name: string }[]).slice(-2).map((c) => c.name)).toEqual(['doc', 'transcript'])
    expect(db.prepare('SELECT doc, transcript, revision, hash FROM shares').get()).toEqual({ doc: '{"a":1}', transcript: '[]', revision: 1, hash: '' })
    db.close()
  })

  it('is listed however many there are', async () => {
    const direct = new DatabaseSync(join(s.dir, 'test.sqlite'))
    const add = direct.prepare(`INSERT INTO shares (id, token, workspace_id, owner_id, note_id, title, visibility, created_at, updated_at, doc) VALUES (?, ?, ?, ?, ?, 't', 'private', 1, 1, '{}')`)
    // at once: a write each would keep this process, and the server in it, busy for seconds
    direct.exec('BEGIN')
    for (let i = 0; i < 1500; i++) add.run(`s${String(i).padStart(5, '0')}`, `t${i}`, ws, ana.user.id, `n${i}`)
    direct.exec('COMMIT')
    direct.close()
    const first = (await s.api<Share[]>('GET', '/api/v1/shares', ana.token)).body
    const rest = (await s.api<Share[]>('GET', `/api/v1/shares?after=${first.at(-1)!.id}`, ana.token)).body
    expect([first.length, rest.length, new Set([...first, ...rest].map((x) => x.id)).size]).toEqual([1000, 500, 1500])
  })
})
