import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { Db } from '../src/db.ts'
import { createHttpServer, type Route } from '../src/http.ts'
import type { Mail } from '../src/mail.ts'
import type { Role, SignedIn } from '../src/protocol.ts'
import { routes } from '../src/routes/index.ts'
import { MIGRATIONS } from '../src/schema.ts'
import { createWorkspace, invite } from '../src/workspaces.ts'

export const PASSWORD = 'correct horse battery'

export interface Result<T = any> { status: number; body: T; headers: Headers; text: string }

/** A whole server on a throwaway folder and a free port. `email: true` captures mail instead of sending it. */
export async function testServer(options: { email?: boolean; extra?: Route[]; env?: Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acai-server-'))
  const config = loadConfig({ ...options.env, ACAI_DATA: dir })
  const mails: Mail[] = []
  const logs: string[] = []
  const app = createApp(config, new Db(join(dir, 'test.sqlite'), MIGRATIONS), {
    mail: { enabled: !!options.email, send: async (m) => { mails.push(m) } },
    log: (message, data) => { logs.push(`${message} ${JSON.stringify(data ?? {})}`) },
  })
  const server = createHttpServer(app, [...routes, ...(options.extra ?? [])])
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  app.config.publicUrl = url

  async function send<T = any>(path: string, init: RequestInit = {}): Promise<Result<T>> {
    const r = await fetch(url + path, { redirect: 'manual', ...init })
    const text = await r.text()
    return { status: r.status, headers: r.headers, text, body: (r.headers.get('content-type')?.includes('json') && text ? JSON.parse(text) : text) as T }
  }

  /** An API call as the desktop app makes it. */
  const api = <T = any>(method: string, path: string, token?: string | null, body?: unknown): Promise<Result<T>> =>
    send<T>(path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })

  /** A browser: keeps the cookie and posts forms from this site. `cookie`: already signed in. */
  function browser(cookie = '') {
    const go = async (path: string, init: RequestInit = {}): Promise<Result<string>> => {
      const r = await send<string>(path, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined) } })
      const set = r.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]!.endsWith('=') ? '' : set.split(';')[0]!
      return r
    }
    const csrf = async (path = '/'): Promise<string> => /name="csrf" value="([^"]+)"/.exec((await go(path)).text)?.[1] ?? ''
    const post = (path: string, fields: Record<string, string>, origin: string | null = url): Promise<Result<string>> =>
      go(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) }, body: new URLSearchParams(fields).toString() })
    return { get: (path: string) => go(path), post, csrf, cookie: () => cookie }
  }

  /** A raw request line, to send paths that `fetch` would tidy up first. */
  const raw = (path: string, headers: Record<string, string> = {}): Promise<number> => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, headers }, (res) => { res.resume(); resolve(res.statusCode!) })
    r.on('error', reject)
    r.end()
  })

  const operator = { id: null, label: 'operator', ip: '' }
  const tokenOf = (link: string): string => new URL(link).searchParams.get('token')!
  /** The newest invitation or sign-in link, from the returned value or from the captured mail. */
  const mailedToken = (): string => tokenOf(/https?:\/\/\S+/.exec(mails.at(-1)!.text)![0])

  /** Creates the account (or signs in) through an invitation, as the app does. */
  async function join_(workspaceId: string, email: string, role: Role): Promise<SignedIn> {
    const made = await invite(app, { workspaceId, email, role, actor: operator })
    const token = made.link ? tokenOf(made.link) : mailedToken()
    const r = await api<SignedIn>('POST', '/api/v1/auth/accept-invite', null, { token, name: email.split('@')[0], password: PASSWORD })
    if (r.status !== 200) throw new Error(`could not join: ${r.status} ${r.text}`)
    app.limiter = new (app.limiter.constructor as new () => typeof app.limiter)()
    return r.body
  }

  /** A workspace with its owner. */
  async function workspace(name: string, ownerEmail: string) {
    const id = createWorkspace(app, name)
    return { id, owner: await join_(id, ownerEmail, 'owner') }
  }

  return {
    app, url, dir, mails, logs, send, api, raw, browser, tokenOf, mailedToken, operator, join: join_, workspace,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      app.db.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}
export type TestServer = Awaited<ReturnType<typeof testServer>>
