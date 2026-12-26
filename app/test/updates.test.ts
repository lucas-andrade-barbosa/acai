import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { updatesContract, type UpdateState } from '@shared/contracts/updates'
import { defineModule } from '@main/core/module'
import { fromGitHub } from '@main/modules/updates/download'
import { AUTO, LATER, updatesModule, type UpdatePorts } from '@main/modules/updates/updates'
import { compareVersions, parseVersion } from '@main/modules/updates/version'
import type { RecordingState } from '@main/services'
import { testHost } from './helpers'

describe('versions', () => {
  it('are compared by number, not as text', () => {
    const order = ['0.1.0', '0.2.0', '0.10.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1']
    for (let i = 1; i < order.length; i++) expect(compareVersions(parseVersion(order[i]!)!, parseVersion(order[i - 1]!)!), order[i]).toBeGreaterThan(0)
    expect(compareVersions(parseVersion('v1.2.3+build.9')!, parseVersion('1.2.3')!)).toBe(0)
    for (const bad of ['1.2', 'latest', 'v1.2.3/..', '1.2.3-']) expect(parseVersion(bad), bad).toBeNull()
  })
})

describe('where installers may come from', () => {
  it('is GitHub over https only', () => {
    for (const ok of ['https://github.com/a/b/releases/download/v1/x.exe', 'https://objects.githubusercontent.com/x', 'https://release-assets.githubusercontent.com/x']) expect(fromGitHub(new URL(ok)), ok).toBe(true)
    for (const bad of ['http://github.com/x', 'https://github.com.example.com/x', 'https://evilgithubusercontent.com/x', 'https://github.com@example.com/x', 'file:///x', 'https://api.github.io/x']) expect(fromGitHub(new URL(bad)), bad).toBe(false)
  })
})

const INSTALLER = Buffer.from('not really an installer, only bytes to check'.repeat(100))
const sha = (b: Buffer) => `sha256:${createHash('sha256').update(b).digest('hex')}`

let server: Server
let origin: string
let requests: string[]
let release: { status: number; tag: string; asset: Record<string, unknown> | null }
/** what the list of releases holds, for the beta choice */
let listed: { tag: string; draft?: boolean }[]
let file: Buffer

beforeEach(async () => {
  requests = []
  file = INSTALLER
  release = { status: 200, tag: 'v0.2.0', asset: {} }
  listed = []
  server = createServer((req, res) => {
    requests.push(req.url!)
    if (req.url === '/repos/lucas-andrade-barbosa/acai/releases/latest') {
      res.writeHead(release.status, { 'Content-Type': 'application/json' })
      const assets = release.asset ? [{ name: 'Acai-windows-x64-0.2.0.exe', size: INSTALLER.length, digest: sha(INSTALLER), browser_download_url: `${origin}/download`, ...release.asset }] : []
      return res.end(release.status === 200 ? JSON.stringify({ tag_name: release.tag, assets }) : '{}')
    }
    if (req.url === '/repos/lucas-andrade-barbosa/acai/releases?per_page=30') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify(listed.map(({ tag, draft }) => ({ tag_name: tag, draft, assets: [{ name: `Acai-windows-x64-${tag.slice(1)}.exe`, size: INSTALLER.length, digest: sha(INSTALLER), browser_download_url: `${origin}/download` }] }))))
    }
    if (req.url === '/download') { res.writeHead(302, { Location: '/file' }); return res.end() }
    if (req.url === '/away') { res.writeHead(302, { Location: 'http://example.invalid/file' }); return res.end() }
    res.writeHead(200)
    res.end(file)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

let t: ReturnType<typeof testHost>

function start(over: Partial<UpdatePorts> = {}, recording: () => RecordingState = () => 'idle', others: Parameters<typeof testHost>[0] = []) {
  const ran: Buffer[] = []
  const spies = { runInstaller: vi.fn(async (path: string) => { ran.push(readFileSync(path)) }), quit: vi.fn(), openPage: vi.fn(async () => {}) }
  let clock = 1_000_000_000
  const owed = { words: false }
  const recorder = defineModule({ id: 'recording', setup: (ctx) => ctx.provide('recording', { busy: () => recording() !== 'idle' || owed.words } as never) })
  const module = updatesModule((ctx) => ({ api: origin, fetch, version: '0.1.0', platform: 'win32', dir: join(ctx.paths.userData, 'updates'), firstLook: 0, now: () => clock, ...spies, ...over }))
  t = testHost([...others, recorder, module])
  const api = t.client(updatesContract)
  return { api, ran, ...spies, owed, later: (ms: number) => { clock += ms }, installer: () => join(t.dir, 'updates', 'Acai-setup-0.2.0.exe') }
}

describe('updates', () => {
  afterEach(async () => {
    await t.dispose()
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
  })

  it('finds a newer version, downloads it on request, checks it, runs it and quits', async () => {
    const app = start()
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.2.0', canInstall: true, problem: null })
    // nothing is downloaded until the person asks
    expect(requests).toHaveLength(1)
    expect(await app.api.install()).toMatchObject({ status: 'available' })
    expect(await app.api.download()).toMatchObject({ status: 'ready', latest: '0.2.0', canInstall: true, problem: null })
    // and nothing closes until the person asks again
    expect(app.runInstaller).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
    expect(await app.api.install()).toMatchObject({ status: 'installing' })
    expect(app.runInstaller).toHaveBeenCalledWith(app.installer())
    expect(app.ran[0]!.equals(INSTALLER)).toBe(true)
    expect(app.quit).toHaveBeenCalledOnce()
    expect(t.sent.some((e) => e.channel === 'updates:changed' && (e.payload as UpdateState).status === 'downloading')).toBe(true)
  })
  it('offers pre-releases only with the beta choice on, the highest version first', async () => {
    listed = [{ tag: 'v0.2.0' }, { tag: 'v0.3.0-beta.2' }, { tag: 'v0.9.0', draft: true }, { tag: 'v0.3.0-beta.11' }, { tag: 'nightly' }]
    const app = start()
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.2.0' })
    expect(requests).toEqual(['/repos/lucas-andrade-barbosa/acai/releases/latest'])
    t.host.settings.set('updates.beta', true)
    expect(await app.api.state()).toMatchObject({ status: 'idle', latest: null })
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.3.0-beta.11', canInstall: true })
    expect(await app.api.download()).toMatchObject({ status: 'ready' })
  })
  it('never goes back to an older version when the beta choice is turned off, and says it waits', async () => {
    const app = start({ version: '0.3.0-beta.1' })
    expect(await app.api.check()).toMatchObject({ status: 'waiting', latest: null })
    release.status = 404
    expect(await app.api.check()).toMatchObject({ status: 'waiting' })
    // a beta published without GitHub's pre-release mark is still not offered
    release = { status: 200, tag: 'v0.3.0-beta.2', asset: null }
    expect(await app.api.check()).toMatchObject({ status: 'waiting', latest: null })
    release = { status: 200, tag: 'v0.3.0', asset: null }
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.3.0' })
  })
  it('throws away the answer for the other choice when it changes during a check', async () => {
    listed = [{ tag: 'v0.3.0-beta.1' }]
    let change = true
    const app = start({ fetch: async (url, init) => {
      const response = await fetch(url, init)
      if (change) { change = false; t.host.settings.set('updates.beta', true) }
      return response
    } })
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.3.0-beta.1' })
  })
  it('never offers again a beta found before the choice was turned off during a check, whichever answer fails', async () => {
    listed = [{ tag: 'v0.3.0-beta.1' }]
    for (const [failing, end] of [
      // the check under way fails, and the one that follows finds the normal version
      [[1], { status: 'available', latest: '0.2.0', problem: null }],
      // both fail, or only the one that follows: nothing is known of the choice now made
      [[1, 2], { status: 'error', latest: null, canInstall: false, problem: 'check_failed' }],
      [[2], { status: 'error', latest: null, canInstall: false, problem: 'check_failed' }],
    ] as const) {
      let asked = 0
      const app = start({ fetch: async (url, init) => {
        const n = asked++
        // a request takes a while: the check is under way by the time the choice changes
        await new Promise((r) => setImmediate(r))
        if (n === 1) t.host.settings.set('updates.beta', false)
        if ((failing as readonly number[]).includes(n)) throw new TypeError('fetch failed')
        return fetch(url, init)
      } })
      t.host.settings.set('updates.beta', true)
      expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.3.0-beta.1' })
      expect(await app.api.check(), String(failing)).toMatchObject(end)
      expect(asked).toBe(3)
      if (failing[0] === 1) await t.dispose()
    }
  })
  it('says when there is no release, or nothing newer', async () => {
    const app = start()
    release.status = 404
    expect(await app.api.check()).toMatchObject({ status: 'none', latest: null })
    release = { status: 200, tag: 'v0.1.0', asset: {} }
    expect(await app.api.check()).toMatchObject({ status: 'current', latest: null })
    release.tag = 'v0.0.9'
    expect(await app.api.check()).toMatchObject({ status: 'current' })
  })
  it('says nothing is wrong when the repository is private or does not exist yet', async () => {
    const app = start({ fetch: async () => new Response('{"message":"Not Found"}', { status: 404 }) })
    for (const beta of [false, true]) {
      t.host.settings.set('updates.beta', beta)
      expect(await app.api.check(), `beta ${beta}`).toMatchObject({ status: 'none', latest: null, problem: null })
    }
    expect(app.openPage).not.toHaveBeenCalled()
  })
  it('reports a failed check and keeps what an earlier one found', async () => {
    const app = start()
    release.status = 500
    expect(await app.api.check()).toMatchObject({ status: 'error', problem: 'check_failed' })
    release.status = 200
    await app.api.check()
    release.status = 403
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.2.0', problem: 'check_failed' })
  })
  it('refuses an installer whose size or digest is not the published one', async () => {
    for (const bytes of [Buffer.from(INSTALLER).fill(1, 0, 1), INSTALLER.subarray(1), Buffer.concat([INSTALLER, INSTALLER])]) {
      const app = start()
      file = bytes
      await app.api.check()
      expect(await app.api.download()).toMatchObject({ status: 'available', problem: 'verify_failed' })
      await app.api.install()
      expect(app.runInstaller).not.toHaveBeenCalled()
      expect(app.quit).not.toHaveBeenCalled()
      expect(existsSync(app.installer())).toBe(false)
      expect(existsSync(`${app.installer()}.part`)).toBe(false)
      if (bytes.length <= INSTALLER.length) await t.dispose()
    }
  })
  it('does not download without a digest or an installer', async () => {
    const app = start()
    for (const [asset, problem] of [[{ digest: null }, 'no_digest'], [{ digest: 'md5:abc' }, 'no_digest'], [null, 'no_installer']] as const) {
      release.asset = asset
      expect(await app.api.check()).toMatchObject({ status: 'available', canInstall: false, problem })
      await app.api.download()
    }
    expect(requests).not.toContain('/download')
    // the person is sent to the release page instead, at an address built here
    expect(app.openPage).toHaveBeenLastCalledWith('https://github.com/lucas-andrade-barbosa/acai/releases/tag/v0.2.0')
  })
  it('refuses a download address outside GitHub, also after a redirect', async () => {
    // would hand out the right bytes from anywhere, so only the address check can stop it
    const foreign: string[] = []
    const anywhere: UpdatePorts['fetch'] = async (url, init) => {
      if (new URL(url).origin === origin) return fetch(url, init)
      foreign.push(url)
      return new Response(INSTALLER)
    }
    const app = start({ fetch: anywhere })
    // the first address has to be this repository's release files
    for (const url of ['http://example.invalid/file', `${'http://'}localhost:1/file`, 'https://github.com/someone/else/releases/download/v0.2.0/x.exe',
      'https://github.com/lucas-andrade-barbosa/acai/releases/download/../../../../someone/else/x.exe', 'https://objects.githubusercontent.com/x.exe']) {
      release.asset = { browser_download_url: url }
      expect(await app.api.check()).toMatchObject({ status: 'available', canInstall: false, problem: 'no_installer' })
      await app.api.download()
    }
    // and a redirect may not leave GitHub either
    release.asset = { browser_download_url: `${origin}/away` }
    await app.api.check()
    expect(await app.api.download()).toMatchObject({ status: 'available', problem: 'download_failed' })
    expect(foreign).toEqual([])
    expect(app.runInstaller).not.toHaveBeenCalled()
  })
  it('never closes the app while recording, and keeps what it downloaded', async () => {
    let state: RecordingState = 'recording'
    const app = start({}, () => state)
    await app.api.check()
    expect(await app.api.download()).toMatchObject({ status: 'ready', problem: null })
    expect(await app.api.install()).toMatchObject({ status: 'ready', problem: 'recording' })
    expect(app.runInstaller).not.toHaveBeenCalled()
    expect(existsSync(app.installer())).toBe(true)
    state = 'idle'
    expect(await app.api.install()).toMatchObject({ status: 'installing', problem: null })
    expect(app.quit).toHaveBeenCalledOnce()
  })
  it('does not run a file that was changed while it waited', async () => {
    const app = start()
    await app.api.check()
    await app.api.download()
    writeFileSync(app.installer(), Buffer.from(INSTALLER).fill(1, 0, 1))
    expect(await app.api.install()).toMatchObject({ status: 'available', problem: 'verify_failed' })
    expect(app.runInstaller).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
    expect(existsSync(app.installer())).toBe(false)
  })
  it('finds at the next start what was downloaded and not used, and takes the rest away', async () => {
    const app = start()
    const dir = join(t.dir, 'updates')
    mkdirSync(dir)
    writeFileSync(app.installer(), INSTALLER)
    for (const old of ['Acai-setup-0.1.0.exe', 'Acai-setup-0.0.9.exe', 'Acai-setup-0.2.0.exe.part', 'other.exe']) writeFileSync(join(dir, old), 'x')
    await t.host.start()
    await vi.waitFor(async () => expect(await app.api.state()).toMatchObject({ status: 'ready', latest: '0.2.0', canInstall: true }))
    expect(readdirSync(dir)).toEqual(['Acai-setup-0.2.0.exe'])
    expect(requests).not.toContain('/download')
    // a file that only has the name is not taken for it
    writeFileSync(app.installer(), 'x')
    expect(await app.api.check()).toMatchObject({ status: 'available', canInstall: true })
    expect(existsSync(app.installer())).toBe(false)
  })
  it('keeps no installer when it is not going to look', async () => {
    const app = start()
    mkdirSync(join(t.dir, 'updates'))
    writeFileSync(app.installer(), INSTALLER)
    t.host.settings.set(AUTO, false)
    await t.host.start()
    expect(existsSync(app.installer())).toBe(false)
  })
  it('takes only the installer named for the release', async () => {
    const app = start()
    release.asset = { name: 'Acai-windows-x64-0.1.9.exe' }
    expect(await app.api.check()).toMatchObject({ status: 'available', canInstall: false, problem: 'no_installer' })
  })
  it('waits for the words of a recording that has stopped', async () => {
    const app = start()
    await app.api.check()
    await app.api.download()
    app.owed.words = true
    expect(await app.api.install()).toMatchObject({ status: 'ready', problem: 'recording' })
    expect(app.runInstaller).not.toHaveBeenCalled()
    app.owed.words = false
    expect(await app.api.install()).toMatchObject({ status: 'installing' })
  })
  it('looks by itself after the start, and only looks', async () => {
    const app = start()
    expect(t.host.settings.get(AUTO)).toBe(true)
    expect(t.host.settings.get(LATER)).toBe(0)
    await t.host.start()
    await vi.waitFor(async () => expect(await app.api.state()).toMatchObject({ status: 'available', latest: '0.2.0' }))
    expect(requests).toEqual(['/repos/lucas-andrade-barbosa/acai/releases/latest'])
  })
  it('asks nothing before the introduction ends, nor after it if the switch was turned off there', async () => {
    for (const keep of [true, false]) {
      requests.length = 0
      const app = start({}, undefined, [defineModule({ id: 'onboarding', settings: { 'onboarding.started': z.boolean().default(true), 'onboarding.done': z.boolean().default(false) }, setup: () => {} })])
      await t.host.start()
      await new Promise((r) => setTimeout(r, 50))
      expect(requests).toEqual([])
      if (!keep) t.host.settings.set(AUTO, false)
      t.host.settings.set('onboarding.done', true)
      if (keep) await vi.waitFor(async () => expect(await app.api.state()).toMatchObject({ status: 'available' }))
      else { await new Promise((r) => setTimeout(r, 50)); expect(requests).toEqual([]) }
      if (keep) await t.dispose()
    }
  })
  it('says nothing when a look of its own fails and there was already a version to get', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const app = start()
      await t.host.start()
      await vi.waitFor(async () => expect(await app.api.state()).toMatchObject({ status: 'available' }))
      release.status = 500
      t.sent.length = 0
      app.later(86_400_000)
      vi.advanceTimersByTime(3_600_000)
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      await new Promise((r) => setTimeout(r, 50))
      expect(await app.api.state()).toMatchObject({ status: 'available', latest: '0.2.0', problem: null })
      expect(t.sent.filter((e) => e.channel === 'updates:changed')).toEqual([])
    } finally { vi.useRealTimers() }
  })
  it('opens the release page on other systems', async () => {
    const app = start({ platform: 'linux' })
    // the Windows installer alone is nothing for it
    expect(await app.api.check()).toMatchObject({ status: 'current', latest: null })
    release.asset = { name: `Acai-linux-${process.arch}-0.2.0.deb` }
    expect(await app.api.check()).toMatchObject({ status: 'available', canInstall: false, problem: null })
    await app.api.download()
    expect(app.openPage).toHaveBeenCalledOnce()
    expect(requests).not.toContain('/download')
  })
  it('does not send a Mac to a release that has nothing for it', async () => {
    const app = start({ platform: 'darwin' })
    expect(await app.api.check()).toMatchObject({ status: 'current', latest: null, canInstall: false, problem: null })
  })
  it('tells a Mac of a release that brings its disk image, and leaves the download to the person', async () => {
    release.asset = { name: `Acai-mac-${process.arch}-0.2.0.dmg` }
    const app = start({ platform: 'darwin' })
    expect(await app.api.check()).toMatchObject({ status: 'available', latest: '0.2.0', canInstall: false, problem: null })
    await app.api.download()
    expect(app.openPage).toHaveBeenCalledWith('https://github.com/lucas-andrade-barbosa/acai/releases/tag/v0.2.0')
    expect(requests).not.toContain('/download')
    expect(app.runInstaller).not.toHaveBeenCalled()
  })
  it('keeps running when the installer does not start', async () => {
    const app = start({ runInstaller: async () => { throw new Error('nope') } })
    await app.api.check()
    await app.api.download()
    expect(await app.api.install()).toMatchObject({ status: 'ready', problem: 'run_failed' })
    expect(app.quit).not.toHaveBeenCalled()
  })
  it('checks at start and once a day while the setting is on', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const app = start()
      t.host.settings.set(AUTO, false)
      requests.length = 0
      await t.host.start()
      vi.advanceTimersByTime(3_600_000)
      expect(await app.api.state()).toMatchObject({ status: 'idle' })
      t.host.settings.set(AUTO, true)
      await vi.waitFor(async () => expect(await app.api.state()).toMatchObject({ status: 'available' }))
      app.later(3_600_000)
      vi.advanceTimersByTime(3_600_000)
      expect(requests).toHaveLength(1)
      app.later(86_400_000)
      vi.advanceTimersByTime(3_600_000)
      await vi.waitFor(() => expect(requests).toHaveLength(2))
    } finally { vi.useRealTimers() }
  })
  it('stays off the network in a demo run with no server', async () => {
    const app = start({ api: null, fetch: () => { throw new Error('no network') } })
    expect(await app.api.check()).toMatchObject({ status: 'none' })
  })
})
