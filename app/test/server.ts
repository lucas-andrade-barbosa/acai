/** A real Açaí server on this computer, for tests: its own process, a throwaway folder, a free port. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../../server')

const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)) })
})

export async function localServer(extra: Record<string, string> = {}) {
  const data = mkdtempSync(join(tmpdir(), 'acai-srv-'))
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const env = { ...process.env, ACAI_DATA: data, ACAI_PORT: String(port), ACAI_HOST: '127.0.0.1', ACAI_PUBLIC_URL: url, ...extra }
  // tests run under Node, but Playwright's `process.execPath` could be anything; `node` is the one that runs the server
  const node = process.env.npm_node_execpath ?? 'node'
  let child: ChildProcess | undefined

  async function start(): Promise<void> {
    child = spawn(node, ['src/main.ts'], { cwd: root, env, stdio: 'ignore' })
    // up to 25 s: on a busy computer starting Node alone takes many
    for (let i = 0; i < 500; i++) {
      try { if ((await fetch(`${url}/healthz`)).ok) return } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('the server did not start')
  }
  async function stop(): Promise<void> {
    const running = child
    child = undefined
    if (!running || running.exitCode !== null) return
    await new Promise((resolve) => { running.once('exit', resolve); running.kill() })
  }
  const cli = (...args: string[]): string => execFileSync(node, ['src/cli.ts', ...args], { cwd: root, env, encoding: 'utf8' })

  await start()
  return {
    url, start, stop, cli,
    /** the database file, to look at what is there without asking the server */
    file: join(data, 'acai.sqlite'),
    /** A new workspace; the link its owner joins with. */
    workspace(name: string, owner: string): string { return /http\S+/.exec(cli('create-workspace', name, owner))![0] },
    /** Calls the API as a test would check it from outside. */
    async api<T = any>(method: string, path: string, token?: string, body?: unknown): Promise<T> {
      const r = await fetch(url + path, {
        method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const text = await r.text()
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`)
      return (text ? JSON.parse(text) : undefined) as T
    },
    async close(): Promise<void> {
      await stop()
      rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    },
  }
}
export type LocalServer = Awaited<ReturnType<typeof localServer>>

/** Makes a member account from an invitation link, outside the app. */
export async function accept(server: LocalServer, link: string, name: string, password = 'test-password-only'): Promise<{ token: string }> {
  return server.api('POST', '/api/v1/auth/accept-invite', undefined, { token: new URL(link).searchParams.get('token'), name, password })
}

/** Turns questions about shared notes on, or off, in every workspace of this person, with an AI address of one's own, on the administration page, as its owner would. Start the server with `ASKING`. */
export async function allowQuestions(server: LocalServer, email: string, enabled = true, password = 'test-password-only'): Promise<void> {
  const send = (path: string, fields: Record<string, string>, cookie = '') => fetch(server.url + path, { method: 'POST', redirect: 'manual', headers: { origin: server.url, cookie }, body: new URLSearchParams(fields) })
  const cookie = (await send('/login', { email, password })).headers.get('set-cookie')!.split(';')[0]!
  const get = async (path: string) => (await fetch(server.url + path, { headers: { cookie } })).text()
  for (const workspace of new Set((await get('/admin')).match(/\/admin\/[\w-]+/g))) {
    const path = `${workspace}/questions`
    const csrf = /name="csrf" value="([^"]+)"/.exec(await get(path))![1]!
    const saved = await send(path, { csrf, choice: ASKING.ACAI_AI_ADDRESSES, model: 'm1', key: 'sk-invented-key-0123456789', monthly: '500', ...(enabled ? { enabled: 'on' } : {}) }, cookie)
    if (saved.status !== 303) throw new Error(`questions were not changed: ${saved.status}`)
  }
}
/** The address is never called: nothing in these tests asks a question. */
export const ASKING = { ACAI_SECRET: 'test-secret-'.repeat(4), ACAI_AI_ADDRESSES: 'https://ai.example.org/v1' }
