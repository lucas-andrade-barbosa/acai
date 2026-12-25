import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { updatesContract, type UpdateProblem, type UpdateState } from '@shared/contracts/updates'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { safeError } from '../../core/uncaught'
import { removeTree } from '../../lib/remove'
import type {} from '../../services'
import { DownloadError, downloadInstaller, fromGitHub, type Fetch, type Installer } from './download'
import { compareVersions, formatVersion, parseVersion } from './version'

const REPO = 'lucas-andrade-barbosa/acai'
export const AUTO = 'updates.checkAutomatically'
/** also offer pre-releases; turning it off never goes back to an older version */
export const BETA = 'updates.beta'
const DAY = 86_400_000
const MAX_INSTALLER = 2_000_000_000

/** Everything that needs Electron, so the module can run in tests. */
export interface UpdatePorts {
  /** where the releases API is; null means no network at all (demo runs) */
  api: string | null
  fetch: Fetch
  version: string
  platform: NodeJS.Platform
  /** where installers are downloaded to; emptied at start */
  dir: string
  /** starts the installer on its own; rejects when it cannot start */
  runInstaller(path: string): Promise<void>
  quit(): void
  openPage(url: string): Promise<void>
  now(): number
}

const releaseSchema = z.object({
  tag_name: z.string().max(100),
  draft: z.boolean().default(false),
  assets: z.array(z.object({ name: z.string(), size: z.number(), browser_download_url: z.string(), digest: z.string().nullish() })).default([]),
})
type Release = { version: string; tag: string; installer: Installer | null; problem: 'no_installer' | 'no_digest' | null }

/**
 * The Windows installer of a release, usable only when its name carries the release's version, it is filed where
 * this repository's releases are, and GitHub publishes its size and SHA-256.
 */
function pickInstaller(assets: z.infer<typeof releaseSchema>['assets'], version: string, ours: (url: URL) => boolean): Pick<Release, 'installer' | 'problem'> {
  const asset = assets.find((a) => a.name === `Acai-windows-x64-${version}.exe` && URL.canParse(a.browser_download_url) && ours(new URL(a.browser_download_url)))
  if (!asset) return { installer: null, problem: 'no_installer' }
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]?.toLowerCase()
  if (!sha256 || !Number.isInteger(asset.size) || asset.size <= 0 || asset.size > MAX_INSTALLER) return { installer: null, problem: 'no_digest' }
  return { installer: { url: asset.browser_download_url, size: asset.size, sha256 }, problem: null }
}

/** The highest version among releases that are out, pre-releases included; GitHub lists them by date, not by version. */
function newest(releases: z.infer<typeof releaseSchema>[]): z.infer<typeof releaseSchema> | null {
  const read = releases.flatMap((r) => { const v = r.draft ? null : parseVersion(r.tag_name); return v ? [{ r, v }] : [] })
  return read.sort((a, b) => compareVersions(b.v, a.v))[0]?.r ?? null
}
/** what the tray asks for */
export interface UpdatesService { check(): Promise<UpdateState> }
declare module '../../core/module' { interface Services { updates: UpdatesService } }

export function updatesModule(createPorts: (ctx: Ctx) => UpdatePorts): MainModule {
  let timer: NodeJS.Timeout | undefined
  let begin = async (): Promise<void> => {}
  const abort = new AbortController()
  return defineModule({
    id: 'updates',
    // off until the person turns it on: nothing goes to the network before they have seen the switch
    settings: { [AUTO]: z.boolean().default(false), [BETA]: z.boolean().default(false) },
    setup(ctx) {
      const ports = createPorts(ctx)
      let release: Release | null = null
      let checking: Promise<UpdateState> | null = null
      let state: UpdateState = { status: 'idle', current: ports.version, latest: null, canInstall: false, progress: 0, checkedAt: null, problem: null }

      const set = (next: Partial<UpdateState>): UpdateState => {
        state = { ...state, ...next }
        ctx.broadcast(updatesContract, 'changed', state)
        return state
      }
      /** recording, or words of a recording still to be written: the app must not be restarted */
      const recording = (): boolean => {
        let service: Services['recording']
        try { service = ctx.use('recording') } catch { return false }
        return service.busy()
      }
      /** the local stand-in of demo runs is the only address that is not GitHub */
      const standIn = (url: URL): boolean => ctx.fake && !!ports.api && url.origin === new URL(ports.api).origin
      const ourRelease = (url: URL): boolean => standIn(url) || (url.origin === 'https://github.com' && url.pathname.startsWith(`/${REPO}/releases/download/`))
      const installing = (): boolean => state.status === 'downloading' || state.status === 'installing'
      const offered = (problem: UpdateProblem | null = release!.problem): UpdateState => {
        const windows = ports.platform === 'win32'
        // other systems always go to the release page, so a missing Windows installer is nothing to mention
        const theirs = !windows && (problem === 'no_installer' || problem === 'no_digest')
        return set({ status: 'available', latest: release!.version, canInstall: windows && !!release!.installer, problem: theirs ? null : problem, progress: 0 })
      }
      const nothing = (status: 'current' | 'none' | 'waiting'): UpdateState => {
        release = null
        return set({ status, latest: null, canInstall: false, problem: null, checkedAt: ports.now() })
      }

      /** the newest release of the chosen kind; null when there is none */
      const find = async (beta: boolean): Promise<z.infer<typeof releaseSchema> | null> => {
        // GitHub's "latest" leaves pre-releases out, so the beta choice reads the list instead
        const response = await ports.fetch(`${ports.api}/repos/${REPO}/releases${beta ? '?per_page=30' : '/latest'}`, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Acai' }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        })
        if (response.status === 404) return null
        if (!response.ok) throw new Error(`status ${response.status}`)
        return beta ? newest(z.array(releaseSchema).parse(await response.json())) : releaseSchema.parse(await response.json())
      }

      const ask = async (): Promise<UpdateState> => {
        set({ status: 'checking', problem: null })
        const current = parseVersion(ports.version)
        if (!ports.api) return nothing('none')
        const beta = ctx.settings.get<boolean>(BETA)
        // on a beta with the choice off again: it stays until a newer normal version is out
        const waits = !beta && !!current?.pre.length
        // the choice changed while the answer was on its way: this one, and what was found before it, belong to the other choice
        const changed = (): boolean => beta !== ctx.settings.get<boolean>(BETA)
        const again = (): Promise<UpdateState> => { release = null; set({ latest: null, canInstall: false, checkedAt: null }); return ask() }
        try {
          const body = await find(beta)
          if (changed()) return again()
          if (!body) return nothing(waits ? 'waiting' : 'none')
          const latest = parseVersion(body.tag_name)
          if (!latest || !current) throw new Error('unreadable version')
          // a release with a pre-release number is a beta, however it was marked when published
          if (compareVersions(latest, current) <= 0 || (!beta && latest.pre.length)) return nothing(waits ? 'waiting' : 'current')
          const version = formatVersion(latest)
          // the Mac disk image may come later than the Windows installer, or not at all: until then there is nothing to get
          if (ports.platform === 'darwin' && !body.assets.some((a) => a.name === `Acai-mac-${process.arch}-${version}.dmg`)) return nothing(waits ? 'waiting' : 'current')
          release = { version, tag: body.tag_name, ...pickInstaller(body.assets, version, ourRelease) }
          state = { ...state, checkedAt: ports.now() }
          return offered()
        } catch (e) {
          ctx.log.warn('update check failed', { error: (e as Error).name })
          if (changed()) return again()
          // what an earlier check found is still true
          return release ? offered('check_failed') : set({ status: 'error', problem: 'check_failed' })
        }
      }
      const check = (): Promise<UpdateState> => {
        if (installing()) return Promise.resolve(state)
        return (checking ??= ask().finally(() => { checking = null }))
      }

      const openRelease = (): Promise<void> =>
        // built here from the tag: no address from the server is ever opened
        ports.openPage(`https://github.com/${REPO}/releases/${release ? `tag/${encodeURIComponent(release.tag)}` : 'latest'}`)

      const install = async (): Promise<UpdateState> => {
        if (state.status !== 'available' || !release) return state
        const { installer, version } = release
        if (ports.platform !== 'win32' || !installer) { await openRelease(); return state }
        if (recording()) return offered('recording')
        set({ status: 'downloading', progress: 0, problem: null })
        let file: string
        try {
          file = await downloadInstaller(installer, {
            fetch: ports.fetch, dir: ports.dir, name: `Acai-setup-${version}.exe`, signal: abort.signal,
            allowed: (url) => fromGitHub(url) || standIn(url),
            onProgress: (progress) => set({ progress }),
          })
        } catch (e) {
          const problem = e instanceof DownloadError ? e.problem : 'download_failed'
          ctx.log.warn('update download failed', { problem, reason: e instanceof DownloadError ? e.message : safeError(e) })
          return offered(problem)
        }
        // a recording may have started during the download
        if (recording()) { await rm(file, { force: true }); return offered('recording') }
        set({ status: 'installing', progress: 100 })
        try { await ports.runInstaller(file) } catch (e) {
          ctx.log.error('installer did not start', { code: (e as NodeJS.ErrnoException).code })
          return offered('run_failed')
        }
        ctx.log.info('installer started', { version })
        ports.quit()
        return state
      }

      ctx.provide('updates', { check })
      ctx.handle(updatesContract, { state: () => state, check, install, openRelease })

      const checkWhenDue = (): void => {
        if (ctx.settings.get<boolean>(AUTO) && ports.now() - (state.checkedAt ?? -DAY) >= DAY) void check()
      }
      ctx.bus.on('setting.changed', ({ key }) => {
        // what was found belongs to the other choice; a download the person asked for goes on
        if (key === BETA && !installing() && !checking) {
          release = null
          set({ status: 'idle', latest: null, canInstall: false, problem: null, checkedAt: null })
        }
        if (key === AUTO || key === BETA) checkWhenDue()
      })
      begin = async () => {
        // installers from earlier updates; one still running cannot be removed yet
        try { removeTree(ports.dir) } catch { /* the next start tries again */ }
        checkWhenDue()
        // hourly, so a computer that slept or was offline catches up
        timer = setInterval(checkWhenDue, 3_600_000)
      }
    },
    start() { return begin() },
    stop() { clearInterval(timer); abort.abort() },
  })
}
