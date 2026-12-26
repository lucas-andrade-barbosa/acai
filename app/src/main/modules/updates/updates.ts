import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { updatesContract, type UpdateProblem, type UpdateState } from '@shared/contracts/updates'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { safeError } from '../../core/uncaught'
import { removeTree } from '../../lib/remove'
import type {} from '../../services'
import { DownloadError, downloadInstaller, fromGitHub, isInstaller, type Fetch, type Installer } from './download'
import { compareVersions, formatVersion, parseVersion } from './version'

const REPO = 'lucas-andrade-barbosa/acai'
export const AUTO = 'updates.checkAutomatically'
/** also offer pre-releases; turning it off never goes back to an older version */
export const BETA = 'updates.beta'
/** the notice in the window stays away until then; settings always tell */
export const LATER = 'updates.laterUntil'
const DAY = 86_400_000
const MAX_INSTALLER = 2_000_000_000

/** Everything that needs Electron, so the module can run in tests. */
export interface UpdatePorts {
  /** where the releases API is; null means no network at all (demo runs) */
  api: string | null
  fetch: Fetch
  version: string
  platform: NodeJS.Platform
  /** where installers are downloaded to; at start only one that is newer than the app is kept */
  dir: string
  /** starts the installer on its own, as an update: it asks nothing and opens the app again; rejects when it cannot start */
  runInstaller(path: string): Promise<void>
  /** how long after the start the first look is: the app opens without waiting for the network */
  firstLook: number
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

const fileName = (version: string): string => `Acai-setup-${version}.exe`
/** the files a person on another system can get */
const OTHERS: Partial<Record<NodeJS.Platform, (version: string) => string[]>> = {
  darwin: (v) => [`Acai-mac-${process.arch}-${v}.dmg`],
  linux: (v) => [`Acai-linux-${process.arch}-${v}.AppImage`, `Acai-linux-${process.arch}-${v}.deb`],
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
  let timer: NodeJS.Timeout | undefined, first: NodeJS.Timeout | undefined
  let begin = async (): Promise<void> => {}
  const abort = new AbortController()
  return defineModule({
    id: 'updates',
    // on for everyone, so that nobody stays on an old version without knowing. The introduction shows the switch, and nothing is
    // asked before it ends; only the question goes out, never a download
    settings: { [AUTO]: z.boolean().default(true), [BETA]: z.boolean().default(false), [LATER]: z.number().default(0) },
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
      /** takes away installers that are no longer wanted; one still running cannot go yet, and the next time tries again */
      const tidy = (wanted: (name: string) => boolean): void => {
        try {
          const names = readdirSync(ports.dir)
          if (!names.some(wanted)) { removeTree(ports.dir); return }
          for (const name of names) if (!wanted(name)) removeTree(join(ports.dir, name))
        } catch { /* nothing there, or in use */ }
      }
      const offered = (problem: UpdateProblem | null = release!.problem): UpdateState => {
        const windows = ports.platform === 'win32'
        // other systems always go to the release page, so a missing Windows installer is nothing to mention
        const theirs = !windows && (problem === 'no_installer' || problem === 'no_digest')
        return set({ status: 'available', latest: release!.version, canInstall: windows && !!release!.installer, problem: theirs ? null : problem, progress: 0 })
      }
      const ready = (problem: UpdateProblem | null = null): UpdateState =>
        set({ status: 'ready', latest: release!.version, canInstall: true, problem, progress: 100 })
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

      const ask = async (quietly = false): Promise<UpdateState> => {
        const had = state.status
        // looking again by itself does not take away from the screen what an earlier look found
        if (!quietly || !release) set({ status: 'checking', problem: null })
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
          // the files for the Mac and for Linux may come later than the Windows installer, or not at all: until then there is nothing to get
          const theirs = OTHERS[ports.platform]?.(version)
          if (theirs && !body.assets.some((a) => theirs.includes(a.name))) return nothing(waits ? 'waiting' : 'current')
          const found = { version, tag: body.tag_name, ...pickInstaller(body.assets, version, ourRelease) }
          // got on another day and not used yet
          const here = ports.platform === 'win32' && !!found.installer && await isInstaller(join(ports.dir, fileName(version)), found.installer)
          if (changed()) return again()
          release = found
          state = { ...state, checkedAt: ports.now() }
          tidy((name) => here && name === fileName(version))
          return here ? ready() : offered()
        } catch (e) {
          ctx.log.warn('update check failed', { error: (e as Error).name })
          if (changed()) return again()
          if (!release) return set({ status: 'error', problem: 'check_failed' })
          // what an earlier check found is still true, and nobody asked for this one
          if (quietly) return state
          return had === 'ready' ? ready() : offered('check_failed')
        }
      }
      const check = (quietly = false): Promise<UpdateState> => {
        if (installing()) return Promise.resolve(state)
        return (checking ??= ask(quietly).finally(() => { checking = null }))
      }

      const openRelease = (): Promise<void> =>
        // built here from the tag: no address from the server is ever opened
        ports.openPage(`https://github.com/${REPO}/releases/${release ? `tag/${encodeURIComponent(release.tag)}` : 'latest'}`)

      const download = async (): Promise<UpdateState> => {
        // a look under way may still change what there is to get
        await checking
        if (state.status !== 'available' || !release) return state
        const { installer, version } = release
        if (ports.platform !== 'win32' || !installer) { await openRelease(); return state }
        set({ status: 'downloading', progress: 0, problem: null })
        try {
          await downloadInstaller(installer, {
            fetch: ports.fetch, dir: ports.dir, name: fileName(version), signal: abort.signal,
            allowed: (url) => fromGitHub(url) || standIn(url),
            onProgress: (progress) => set({ progress }),
          })
        } catch (e) {
          const problem = e instanceof DownloadError ? e.problem : 'download_failed'
          ctx.log.warn('update download failed', { problem, reason: e instanceof DownloadError ? e.message : safeError(e) })
          return offered(problem)
        }
        return ready()
      }

      const install = async (): Promise<UpdateState> => {
        await checking
        if (state.status !== 'ready' || !release?.installer) return state
        if (recording()) return ready('recording')
        const { installer, version } = release
        const file = join(ports.dir, fileName(version))
        set({ status: 'installing', problem: null })
        // it may have been waiting for days: what runs is what was published, or nothing
        if (!await isInstaller(file, installer)) {
          tidy(() => false)
          ctx.log.warn('update file changed while it waited')
          return offered('verify_failed')
        }
        // a recording may have started meanwhile
        if (recording()) return ready('recording')
        try { await ports.runInstaller(file) } catch (e) {
          ctx.log.error('installer did not start', { code: (e as NodeJS.ErrnoException).code })
          return ready('run_failed')
        }
        ctx.log.info('installer started', { version })
        ports.quit()
        return state
      }

      ctx.provide('updates', { check: () => check() })
      ctx.handle(updatesContract, { state: () => state, check: () => check(), download, install, openRelease })

      /** the introduction is on the screen, and the switch is in it */
      const welcoming = (): boolean => {
        try { return ctx.settings.get<boolean>('onboarding.started') && !ctx.settings.get<boolean>('onboarding.done') } catch { return false }
      }
      let begun = false
      const checkWhenDue = (): void => {
        if (begun && ctx.settings.get<boolean>(AUTO) && !welcoming() && ports.now() - (state.checkedAt ?? -DAY) >= DAY) void check(true)
      }
      ctx.bus.on('setting.changed', ({ key }) => {
        // what was found belongs to the other choice; a download the person asked for goes on
        if (key === BETA && !installing() && !checking) {
          release = null
          tidy(() => false)
          set({ status: 'idle', latest: null, canInstall: false, problem: null, checkedAt: null })
        }
        if (key === AUTO || key === BETA || key === 'onboarding.done') checkWhenDue()
      })
      begin = async () => {
        // installers of earlier updates go. One that was got and not used yet stays, if the app is going to look and find it again
        const current = parseVersion(ports.version)
        tidy((name) => {
          const version = parseVersion(/^Acai-setup-(.+)\.exe$/.exec(name)?.[1] ?? '')
          return ctx.settings.get<boolean>(AUTO) && !!version && !!current && compareVersions(version, current) > 0
        })
        first = setTimeout(() => { begun = true; checkWhenDue() }, ports.firstLook)
        // hourly, so a computer that slept or was offline catches up
        timer = setInterval(checkWhenDue, 3_600_000)
      }
    },
    start() { return begin() },
    stop() { clearTimeout(first); clearInterval(timer); abort.abort() },
  })
}
