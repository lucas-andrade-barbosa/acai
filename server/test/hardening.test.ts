import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acceptInvite, requestMagicLink } from '../src/accounts.ts'
import { Db } from '../src/db.ts'
import { smtpOptions } from '../src/mail.ts'
import type { SignedIn } from '../src/protocol.ts'
import { MIGRATIONS } from '../src/schema.ts'
import { invite } from '../src/workspaces.ts'
import { PASSWORD, testServer, type Result, type TestServer } from './helpers.ts'

let s: TestServer
let ws: string
let ana: SignedIn
beforeEach(async () => {
  s = await testServer({ email: true })
  const made = await s.workspace('Acme', 'ana@example.com')
  ws = made.id
  ana = made.owner
  s.mails.length = 0
})
afterEach(() => s.close())

/** A request that says, through the proxy, which address it came from. */
const from = (ip: string, path: string, body: unknown) =>
  s.send(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) })
const login = (ip: string, email = 'ana@example.com', password = PASSWORD) => from(ip, '/api/v1/auth/login', { email, password })
/** Counts that many attempts, without paying for that many password checks. */
const spend = (key: string, times: number) => { for (let i = 0; i < times; i++) s.app.limiter.take(key, Infinity, 15 * 60_000) }
const counted = (key: string) => (s.app.limiter as unknown as { windows: Map<string, unknown> }).windows.has(key)

describe('sign-in limits', () => {
  beforeEach(() => { s.app.config.trustProxy = true })

  it('stop one account being guessed from many addresses', async () => {
    spend('signin:email:ana@example.com', 40)
    expect((await login('203.0.113.1', 'ana@example.com', 'wrong password')).status).toBe(429)
  })

  it('do not lock a person out of the address they use', async () => {
    expect((await login('198.51.100.7')).status).toBe(200)
    spend('signin:email:ana@example.com', 40)
    expect((await login('203.0.113.1')).status).toBe(429)
    expect((await login('198.51.100.7')).status).toBe(200)
  })

  it('go on after a flood of other addresses', async () => {
    spend('signin:email:ana@example.com', 40)
    for (let i = 0; i < 120_000; i++) s.app.limiter.count(`redeem:${i}`, 20, 15 * 60_000)
    expect((await login('203.0.113.1', 'ana@example.com', 'wrong password')).status).toBe(429)
  })

  it('count every address of one IPv6 network as one', async () => {
    spend('signin:ip:2001:db8:1:2::/64', 60)
    expect((await login('2001:db8:1:2:aaaa::9', 'someone@example.com')).status).toBe(429)
    expect((await login('2001:db8:1:3::9', 'someone@example.com')).status).toBe(401)
  })

  it('stop one address guessing many accounts, and count nothing more once it is stopped', async () => {
    spend('signin:ip:203.0.113.9', 60)
    expect((await login('203.0.113.9', 'someone@example.com')).status).toBe(429)
    expect([counted('signin:203.0.113.9:someone@example.com'), counted('signin:email:someone@example.com')]).toEqual([false, false])
  })

  it('believe only the address the proxy itself added', async () => {
    expect((await login('10.0.0.1, 198.51.100.7')).status).toBe(200)
    const { ip } = s.app.db.get<{ ip: string }>("SELECT ip FROM audit WHERE action = 'auth.signed_in' ORDER BY id DESC LIMIT 1")!
    expect(ip).toBe('198.51.100.7')
  })
})

describe('the answer to a sign-in attempt', () => {
  const HERE = '198.51.100.7'
  const nobody = 'nobody@example.com'
  const magic = (ip: string, email: string) => from(ip, '/api/v1/auth/magic', { email })
  /** What someone outside sees of an answer. */
  const seen = (r: Result) => [r.status, r.text, r.headers.get('retry-after')]
  /** The statements run on the database until the answer is ready, with what they were given. */
  async function work(run: () => Promise<unknown>): Promise<{ sql: string; params: Record<string, unknown> }[]> {
    const done: { sql: string; params: Record<string, unknown> }[] = []
    const { db } = s.app
    for (const name of ['all', 'get', 'run'] as const) {
      const real = db[name].bind(db) as (sql: string, params?: object) => unknown
      Object.assign(db, { [name]: (sql: string, params = {}) => { done.push({ sql, params: { ...params } }); return real(sql, params) } })
    }
    try { await run() } finally { for (const name of ['all', 'get', 'run'] as const) delete (db as Partial<Db>)[name] }
    return done
  }

  beforeEach(async () => {
    s.app.config.trustProxy = true
    expect((await login(HERE)).status).toBe(200)
  })

  it('takes the same work with and without an account, none of it a scan', async () => {
    const wrong = (email: string) => work(() => login(HERE, email, 'wrong password'))
    const there = await wrong('ana@example.com'), missing = await wrong(nobody)
    expect(there.map((q) => q.sql)).toEqual(missing.map((q) => q.sql))
    const lookup = there.filter((q) => q.sql.includes('auth.signed_in'))
    expect(lookup).toHaveLength(1)
    for (const { sql, params } of [...there, ...missing]) {
      const plan = s.app.db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as Record<string, string>).map((p) => p.detail).join('; ')
      expect(plan).not.toMatch(/SCAN/)
      if (sql === lookup[0]!.sql) expect(plan).toMatch(/audit_sign_ins \(actor=\? AND ip=\? AND at>\?\)/)
    }
  })

  it('is given before anything about the account is looked up, when a link is asked for', async () => {
    // the request itself runs up to its answer without waiting, so what comes after it is not counted
    for (const email of ['ana@example.com', nobody])
      expect([email, await work(async () => requestMagicLink(s.app, email, HERE))]).toEqual([email, []])
    await expect.poll(() => s.mails.length).toBe(1)
  })

  it('stays the same once the account limit is spent', async () => {
    for (const email of ['ana@example.com', nobody]) spend(`signin:email:${email}`, 40)
    const there = await login(HERE, 'ana@example.com', 'wrong password'), missing = await login(HERE, nobody, 'wrong password')
    expect(there.status).toBe(429)
    expect(seen(there).slice(0, 2)).toEqual(seen(missing).slice(0, 2))
    expect(Math.abs(Number(there.headers.get('retry-after')) - Number(missing.headers.get('retry-after')))).toBeLessThanOrEqual(5)
    expect((await login('203.0.113.1')).status).toBe(429)
    expect((await login(HERE)).status).toBe(200)
  })

  it('refuses a held attempt only after checking the password, so that its time says nothing', async () => {
    for (const email of ['ana@example.com', nobody]) spend(`signin:email:${email}`, 40)
    const wrong = async (ip: string, email: string) => (await work(() => login(ip, email, 'wrong password'))).map((q) => q.sql)
    const there = await wrong(HERE, 'ana@example.com')
    expect(there.some((sql) => sql.includes('password FROM users'))).toBe(true)
    expect(await wrong(HERE, nobody)).toEqual(there)
    expect(await wrong('203.0.113.1', 'ana@example.com')).toEqual(there)
  })

  it('counts attempts from every address towards the account limit, known or not', async () => {
    for (const email of ['ana@example.com', nobody]) {
      spend(`signin:email:${email}`, 39 - (email === nobody ? 0 : 1)) // signing in above was one
      await login(HERE, email, 'wrong password')
    }
    const next = async (email: string) => (await login('203.0.113.1', email, 'wrong password')).status
    expect([await next('ana@example.com'), await next(nobody)]).toEqual([429, 429])
  })

  it('stays the same when too many links were asked for, and no more are sent but where the person signs in', async () => {
    const answers = { ana: [] as unknown[], nobody: [] as unknown[] }
    for (let i = 1; i <= 7; i++) {
      answers.ana.push(seen(await magic(`203.0.113.${i}`, 'ana@example.com')))
      answers.nobody.push(seen(await magic(`203.0.113.${i}`, nobody)))
    }
    expect(answers.ana).toEqual(answers.nobody)
    expect(answers.ana.at(-1)).toEqual([202, '', null])
    await expect.poll(() => s.logs.filter((l) => l.startsWith('magic link held back')).length).toBe(2)
    expect(s.mails).toHaveLength(5)
    const here = async (email: string) => { const all = []; for (let i = 0; i < 6; i++) all.push((await magic(HERE, email)).status); return all }
    expect(await here('ana@example.com')).toEqual([202, 202, 202, 202, 202, 429])
    expect(await here(nobody)).toEqual([202, 202, 202, 202, 202, 429])
    await expect.poll(() => s.mails.length).toBe(10)
  })
})

describe('links and cookies', () => {
  it('ends a magic link after its time', async () => {
    await s.api('POST', '/api/v1/auth/magic', null, { email: 'ana@example.com' })
    await expect.poll(() => s.mails.length).toBe(1)
    s.app.db.run('UPDATE magic_links SET expires_at = :past', { past: Date.now() - 1 })
    expect((await s.api('POST', '/api/v1/auth/magic/verify', null, { token: s.mailedToken() })).body.error.code).toBe('link_expired')
  })

  it('brings someone back to the note they were opening', async () => {
    const b = s.browser()
    await b.post('/login/link', { email: 'ana@example.com', next: '/s/abc_123' })
    await expect.poll(() => s.mails.length).toBe(1)
    const link = new URL(/https?:\/\/\S+/.exec(s.mails[0]!.text)![0])
    expect(link.searchParams.get('next')).toBe('/s/abc_123')
    expect((await b.get(link.pathname + link.search)).text).toContain('name="next" value="/s/abc_123"')
    const done = await b.post('/magic', { token: link.searchParams.get('token')!, next: '/s/abc_123' })
    expect(done.headers.get('location')).toBe('/s/abc_123')
  })

  it('puts no other place in the emailed link', async () => {
    for (const next of ['//evil.example', 'https://evil.example', '/password', '/s/x?y=1']) await s.browser().post('/login/link', { email: 'ana@example.com', next })
    await expect.poll(() => s.mails.length).toBe(4)
    expect(s.mails.map((m) => m.text).join()).not.toMatch(/next=|evil/)
  })

  it('marks the cookie Secure when the server is reached over https', async () => {
    const cookie = async (origin: string) => (await s.send('/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin }, body: new URLSearchParams({ email: 'ana@example.com', password: PASSWORD }).toString() })).headers.get('set-cookie')!
    expect(await cookie(s.url)).not.toContain('Secure')
    s.app.config.publicUrl = 'https://acai.example.org'
    expect(await cookie('https://acai.example.org')).toContain('; Secure')
  })

  it('refuses an invitation that was cancelled while the password was being set', async () => {
    await invite(s.app, { workspaceId: ws, email: 'bia@example.com', role: 'member', actor: s.operator })
    const joining = acceptInvite(s.app, { token: s.mailedToken(), name: 'Bia', password: PASSWORD, session: null, ip: '' })
    s.app.db.run('DELETE FROM invites')
    await expect(joining).rejects.toMatchObject({ code: 'link_expired' })
    expect(s.app.db.get("SELECT 1 FROM users WHERE email = 'bia@example.com'")).toBeUndefined()
  })

  it('requires encryption to reach a mail server elsewhere', () => {
    expect(smtpOptions('smtp://u:p@mail.example.org:587')).toMatchObject({ secure: false, requireTLS: true })
    expect(smtpOptions('smtps://mail.example.org')).toMatchObject({ secure: true, port: 465 })
    expect(smtpOptions('smtp://127.0.0.1:2525').requireTLS).toBe(false)
  })

  it('never prints the mail password, not even when the address cannot be read', () => {
    for (const url of ['smtp://ana:s3cret#x@mail.example.org:587', 'smtp://ana:s3cret%zz@mail.example.org', 's3cret']) {
      expect(() => smtpOptions(url)).toThrow(/percent-encoded/)
      const run = spawnSync(process.execPath, ['src/main.ts'], {
        cwd: join(import.meta.dirname, '..'), encoding: 'utf8', timeout: 20_000,
        env: { ...process.env, ACAI_DATA: join(s.app.config.dataDir, 'mail'), ACAI_PORT: '0', ACAI_SMTP_URL: url },
      })
      expect(run.status).toBe(1)
      expect(run.stderr).toContain('ACAI_SMTP_URL is not a valid address')
      expect(run.stdout + run.stderr).not.toContain('s3cret')
    }
    expect(smtpOptions('smtp://ana%40example.com:s3cret%23x@mail.example.org').auth).toEqual({ user: 'ana@example.com', pass: 's3cret#x' })
  }, 60_000)
})

describe('sessions and requests', () => {
  it('end half a year after signing in, however much they are used', async () => {
    s.app.db.run('UPDATE sessions SET created_at = :then', { then: Date.now() - 179 * 86_400_000 })
    expect((await s.api('GET', '/api/v1/me', ana.token)).status).toBe(200)
    s.app.db.run('UPDATE sessions SET created_at = :then', { then: Date.now() - 181 * 86_400_000 })
    expect((await s.api('GET', '/api/v1/me', ana.token)).status).toBe(401)
  })

  it('answer an impossible path with 404', async () => {
    for (const path of ['/\\[', '//[', '/\\evil.example/s/x']) expect([path, await s.raw(path)]).toEqual([path, 404])
  })

  it('let search engines see that shared pages ask to be left out', async () => {
    expect((await s.send('/robots.txt')).text).toContain('Allow: /s/\n')
  })
})

describe('shared pages', () => {
  const share = async (extra: Record<string, unknown>) => (await s.api('POST', `/api/v1/workspaces/${ws}/shares`, ana.token, { noteId: 'n', title: 't', doc: { type: 'doc' }, visibility: 'public', ...extra })).body

  it('split a long transcript into parts', async () => {
    const transcript = Array.from({ length: 60 }, (_, i) => ({ speaker: null, startMs: i, text: `trecho-${i} ${'<'.repeat(5000)}` }))
    const path = new URL((await share({ transcript })).url).pathname
    const first = (await s.send(`${path}?lang=en`)).text
    expect(first).toContain('trecho-0 ')
    expect(first).not.toContain('trecho-59 ')
    expect(first).toContain('Part 1 of 3.')
    expect(first.length).toBeLessThan(600_000)
    expect((await s.send(`${path}?part=3&lang=en`)).text).toContain('trecho-59 ')
    expect((await s.send(`${path}?part=999&lang=en`)).text).toContain('Part 3 of 3.')
    expect((await s.send(`${path}?part=abc&lang=en`)).text).toContain('Part 1 of 3.')
  })

  it('say in words whether a task is done', async () => {
    const doc = { type: 'doc', content: [{ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true } }, { type: 'taskItem', attrs: { checked: false } }] }] }
    const page = (await s.send(`${new URL((await share({ doc })).url).pathname}?lang=en`)).text
    expect(page).toContain('<span class="sr">Done:</span>')
    expect(page).toContain('<span class="sr">To do:</span>')
  })

  it('drop old shares as soon as a retention rule is set', async () => {
    await share({})
    s.app.db.run('UPDATE shares SET updated_at = :then', { then: Date.now() - 40 * 86_400_000 })
    await s.api('PUT', `/api/v1/workspaces/${ws}/policy`, ana.token, { publicLinks: true, transcripts: true, maxExpiryDays: null, retentionDays: 30 })
    expect(s.app.db.all('SELECT id FROM shares')).toEqual([])
  })
})

describe('the database and the command line', () => {
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['src/cli.ts', ...args], {
    cwd: join(import.meta.dirname, '..'), encoding: 'utf8', env: { ...process.env, ACAI_DATA: join(s.dir, 'cli'), ACAI_SMTP_URL: '', ACAI_PUBLIC_URL: '', ...env },
  })
  const cli = (...args: string[]) => {
    const r = run(args)
    expect(r).toMatchObject({ status: 0, stderr: '' })
    return r.stdout
  }
  /** The one sentence a refused command gives. */
  const refusal = (args: string[], env?: Record<string, string>) => {
    const r = run(args, env)
    expect([args, r.status, r.stdout]).toEqual([args, 1, ''])
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1)
    return r.stderr
  }

  it('applies a migration once even when another process got there first', () => {
    const db = new Db(join(s.dir, 'twice.sqlite'), [...MIGRATIONS, MIGRATIONS.at(-1)!])
    expect(db.all('SELECT id FROM _migrations')).toHaveLength(MIGRATIONS.length)
    db.close()
  })

  it('upgrades an older database, which the older version can still use', () => {
    const file = join(s.dir, 'older.sqlite')
    const older = MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === '003-sign-in-addresses'))
    const signIn = (db: Db, ip: string) => db.run("INSERT INTO audit (actor, action, ip, at) VALUES ('ana@example.com', 'auth.signed_in', :ip, 1)", { ip })
    const found = (db: Db) => db.all<{ ip: string }>("SELECT ip FROM audit INDEXED BY audit_sign_ins WHERE actor = 'ana@example.com' AND action = 'auth.signed_in' ORDER BY ip").map((r) => r.ip)
    let db = new Db(file, older)
    signIn(db, 'a')
    db.close()
    db = new Db(file, MIGRATIONS)
    expect(found(db)).toEqual(['a'])
    db.close()
    db = new Db(file, older)
    signIn(db, 'b')
    db.close()
    db = new Db(file, MIGRATIONS)
    expect(found(db)).toEqual(['a', 'b'])
    db.close()
  })

  it('copies nothing, and makes nothing, where there is no database', () => {
    const copy = join(s.dir, 'copy.sqlite'), wrong = join(s.dir, 'wrong')
    for (const args of [['backup', copy], ['workspaces'], ['sign-in-link', 'a@example.com'], ['invite-owner', 'x', 'a@example.com']])
      expect(refusal(args, { ACAI_DATA: wrong })).toContain(`There is no database in ${wrong}`)
    expect([existsSync(copy), existsSync(wrong)]).toEqual([false, false])
  }, 60_000)

  it('says in one sentence what is wrong with a command', () => {
    expect(refusal(['create-workspace'])).toContain('needs a name')
    expect(refusal(['create-workspace', 'Equipe'])).toContain('email address is missing')
    expect(refusal(['create-workspace', 'Our', 'team', 'a@example.com'])).toContain('"team" is not an email address')
    expect(refusal(['sign-in-link', 'nope'])).toContain('"nope" is not an email address')
    expect(refusal(['backup'])).toContain('Name the file')
    expect(refusal(['workspaces'], { ACAI_PUBLIC_URL: 'nowhere' })).toContain('ACAI_PUBLIC_URL must start with')
    expect(run([]).stdout).toContain('Usage:')
    expect(readdirSync(s.dir)).not.toContain('cli')
  }, 60_000)

  it('says in one sentence what the server refuses', () => {
    const id = (cli('create-workspace', 'Equipe', 'a@example.com'), cli('workspaces').split(' ')[0]!)
    expect(refusal(['invite-owner', 'nope', 'a@example.com'])).toContain('no workspace with that id')
    expect(refusal(['backup', join(s.dir, 'no', 'such', 'folder.sqlite')])).toContain('unable to open database')
    const db = new Db(join(s.dir, 'cli', 'acai.sqlite'), MIGRATIONS)
    db.run("INSERT INTO users (id, email, name, created_at) VALUES ('u', 'b@example.com', 'B', 1)")
    db.run("INSERT INTO members (workspace_id, user_id, role, created_at) VALUES (:id, 'u', 'owner', 1)", { id })
    db.close()
    expect(refusal(['invite-owner', id, 'b@example.com'])).toContain('already in the workspace')
  }, 60_000)

  it('invites another owner and copies the database', () => {
    cli('create-workspace', 'Equipe', 'first@example.com')
    const id = cli('workspaces').split(' ')[0]!
    expect(cli('invite-owner', id, 'second@example.com')).toContain('/invite?token=')
    const file = join(s.dir, 'copy.sqlite')
    cli('backup', file)
    const copy = new Db(file, MIGRATIONS)
    expect(copy.all('SELECT email FROM invites ORDER BY email')).toEqual([{ email: 'first@example.com' }, { email: 'second@example.com' }])
    copy.close()
    expect(refusal(['backup', file])).toContain(`${file} already exists`)
  }, 60_000)
})
