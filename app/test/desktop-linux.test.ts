import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path/posix'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { desktopContract } from '@shared/contracts/desktop'
import { desktopModule, type DesktopPorts } from '@main/modules/desktop/desktop'
import { writeLoginItem } from '@main/modules/desktop/login'
import { appImage, autostartFile, execLine, linuxLogin, repairLogin, xdgDir } from '@main/modules/desktop/login-linux'
import { trayWatch, type Reply } from '@main/modules/desktop/tray-linux'
import { registerLinks } from '@main/modules/links/register-linux'
import { testHost } from './helpers'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir().replaceAll('\\', '/'), 'acai-linux-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('whether tray icons are shown', () => {
  const watches: { stop(): void }[] = []
  afterEach(() => { watches.splice(0).forEach((w) => w.stop()); vi.useRealTimers() })
  /** `replies` by program; one that is not there is not installed */
  function watch(replies: Record<string, Reply>, options = {}) {
    const asked: string[] = [], changes: boolean[] = []
    const askNow = (tool: string): Reply => { asked.push(tool); return replies[tool] ?? 'missing' }
    const w = trayWatch({ ask: async (tool) => askNow(tool), askNow }, (shown) => changes.push(shown), options)
    watches.push(w)
    return { w, asked, changes, replies }
  }

  it('understands each of the programs that can ask, and takes the first there is', () => {
    expect(watch({ gdbus: { text: '(<true>,)\n' } }).w.shown()).toBe(true)
    expect(watch({ busctl: { text: 'b true\n' } }).w.shown()).toBe(true)
    expect(watch({ 'dbus-send': { text: 'method return time=1\n   variant       boolean true\n' } }).w.shown()).toBe(true)
    expect(watch({ gdbus: { text: '(<false>,)\n' }, busctl: { text: 'b true\n' } }).w.shown()).toBe(false)
  })
  it('takes no answer, and nobody to ask, as no tray', () => {
    expect(watch({ gdbus: { text: '' } }).w.shown()).toBe(false)
    expect(watch({}).w.shown()).toBe(false)
  })
  it('keeps the last answer when the computer is too busy to give one', () => {
    const { w, replies } = watch({ gdbus: { text: 'true' } })
    expect(w.shown()).toBe(true)
    replies.gdbus = 'late'
    expect(w.shown()).toBe(true)
    replies.gdbus = { text: '' }
    expect(w.shown()).toBe(false)
    replies.gdbus = 'late'
    expect(w.shown()).toBe(false)
  })
  it('looks again from time to time and says only what changed', async () => {
    vi.useFakeTimers()
    const { changes, replies, w } = watch({ gdbus: { text: 'true' } }, { every: 1000 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(changes).toEqual([])
    replies.gdbus = { text: '' }
    await vi.advanceTimersByTimeAsync(3000)
    replies.gdbus = { text: 'true' }
    await vi.advanceTimersByTimeAsync(3000)
    expect(changes).toEqual([false, true])
    w.stop()
    replies.gdbus = { text: '' }
    await vi.advanceTimersByTimeAsync(3000)
    expect(changes).toEqual([false, true])
  })
  it('waits for a desktop that is still loading, but not for ever', async () => {
    vi.useFakeTimers()
    const late = watch({ gdbus: { text: '' } }, { tries: 5, pause: 1000 })
    const shown = late.w.settle()
    await vi.advanceTimersByTimeAsync(2500)
    late.replies.gdbus = { text: 'true' }
    await vi.advanceTimersByTimeAsync(1000)
    expect(await shown).toBe(true)
    const never = watch({}, { tries: 5, pause: 1000 }).w.settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await never).toBe(false)
  })
})

describe('the desktop module without a tray', () => {
  let t: ReturnType<typeof testHost>
  afterEach(() => t.dispose())
  it('quits when the window is closed, whatever the setting says, and tells the settings page', async () => {
    let shown = false
    let closing = (): string => ''
    const ports: DesktopPorts = {
      locale: () => 'pt-BR', tray: () => {}, trayShown: () => shown, loginItem: () => {}, appMenu: () => {}, spellLanguages: () => {}, contextMenu: () => {},
      confirm: async () => true, closing: (action) => { closing = action }, show: () => {}, quit: () => {}, dev: false, dispose: () => {},
    }
    t = testHost([desktopModule(() => ports)])
    let running: { title: string; charges: boolean } | null = null
    t.host.ctx('test').provide('again', { running: () => running })
    await t.host.start()
    expect(closing()).toBe('close')
    expect(await t.client(desktopContract).tray()).toEqual({ shown: false })
    // something would be lost: it asks, as with the setting off
    running = { title: 'x', charges: false }
    expect(closing()).toBe('ask')
    shown = true
    expect(closing()).toBe('hide')
    expect(await t.client(desktopContract).tray()).toEqual({ shown: true })
  })
})

describe('the program an entry starts', () => {
  it('is quoted by the rules', () => {
    expect(execLine('/opt/Açaí/acai', '%U')).toBe('/opt/Açaí/acai %U')
    expect(execLine('/home/a/Meus apps/100% "bom".AppImage')).toBe(String.raw`env "/home/a/Meus apps/100%% \\"bom\\".AppImage"`)
    expect(execLine('/a/$x`y\\z')).toBe('"/a/\\\\$x\\\\`y\\\\\\\\z"')
  })
  it('is the AppImage only when this program runs from it', () => {
    const env = { APPIMAGE: '/home/a/Acai.AppImage', APPDIR: '/tmp/.mount_x' }
    expect(appImage(env, '/tmp/.mount_x/acai')).toBe('/home/a/Acai.AppImage')
    // opened by another AppImage, which leaves its variables behind
    expect(appImage(env, '/opt/Açaí/acai')).toBeNull()
    expect(appImage(env, '/tmp/.mount_xyz/acai')).toBeNull()
    expect(appImage({}, '/opt/Açaí/acai')).toBeNull()
  })
  it('is looked for in the folders the person chose', () => {
    expect(xdgDir({ HOME: '/h', XDG_CONFIG_HOME: '/c' }, 'XDG_CONFIG_HOME', '.config')).toBe('/c')
    expect(xdgDir({ HOME: '/h', XDG_CONFIG_HOME: 'c' }, 'XDG_CONFIG_HOME', '.config')).toBe('/h/.config')
    expect(autostartFile({ HOME: '/h' }, 'id')).toBe('/h/.config/autostart/id.desktop')
  })
})

describe('start with the computer on Linux', () => {
  const entry = (program = '/a b/Acai.AppImage', isPackaged = true) => ({ isPackaged, program, file: join(dir, 'autostart', 'acai.desktop') })
  const text = () => readFileSync(entry().file, 'utf8')
  const change = (from: string, to: string) => writeFileSync(entry().file, text().replace(from, to))

  it('writes the entry, hidden when chosen, and removes it', () => {
    const api = linuxLogin(entry())
    writeLoginItem(api, false, true, true, 'open')
    expect(text()).toBe('[Desktop Entry]\nType=Application\nName=Açaí\nExec="/a b/Acai.AppImage" --hidden\nTryExec=/a b/Acai.AppImage\nTerminal=false\nX-GNOME-Autostart-enabled=true\n')
    writeLoginItem(api, false, true, false, 'hidden')
    expect(text()).toContain('Exec="/a b/Acai.AppImage"\n')
    writeLoginItem(api, false, false, false, 'open')
    expect(existsSync(entry().file)).toBe(false)
    // already gone
    writeLoginItem(api, false, false, false, 'open')
  })
  it('writes nothing in a test, a demo or a run that is not installed', () => {
    writeLoginItem(linuxLogin(entry('/x', false)), false, true, true, 'open')
    writeLoginItem(linuxLogin(entry()), true, true, true, 'open')
    expect(existsSync(dirname(entry().file))).toBe(false)
  })
  it.each(['X-GNOME-Autostart-enabled=false', 'Hidden=true'])('leaves an entry with %s switched off until the person turns it on here', (off) => {
    const api = linuxLogin(entry())
    writeLoginItem(api, false, true, true, 'open')
    change('X-GNOME-Autostart-enabled=true', `X-GNOME-Autostart-Delay=9\n${off}`)
    writeLoginItem(api, false, true, false, 'hidden')
    expect(text()).toContain(`X-GNOME-Autostart-Delay=9\n${off}\n`)
    expect(text()).not.toContain('--hidden')
    repairLogin(entry('/new/Acai.AppImage'), false)
    expect(text()).not.toContain('/new/')
    writeLoginItem(api, false, true, true, 'open')
    expect(api.get().launchItems).toEqual([{ enabled: true }])
  })
  it('follows an AppImage that was moved, keeping how it starts', () => {
    writeLoginItem(linuxLogin(entry()), false, true, true, 'open')
    change('Terminal=false', 'Terminal=false\nX-Mine=1')
    repairLogin(entry('/new/Acai.AppImage'), true)
    repairLogin(entry('/new/Acai.AppImage', false), false)
    expect(text()).toContain('/a b/')
    repairLogin(entry('/new/Acai.AppImage'), false)
    expect(text()).toContain('Exec=/new/Acai.AppImage --hidden\nTryExec=/new/Acai.AppImage\n')
    expect(text()).toContain('X-Mine=1')
    expect(text()).not.toContain('/a b/')
  })
  it('makes no entry, and does not take the place of an installed app', () => {
    repairLogin(entry(), false)
    expect(existsSync(entry().file)).toBe(false)
    writeLoginItem(linuxLogin(entry('/opt/Açaí/acai')), false, true, false, 'open')
    repairLogin(entry(), false, () => true)
    expect(text()).toContain('TryExec=/opt/Açaí/acai\n')
    // removed since
    repairLogin(entry(), false, () => false)
    expect(text()).toContain('TryExec=/a b/Acai.AppImage\n')
  })
})

// a folder of Windows, with its drive letter, is not an absolute one by the rules of Linux
describe.skipIf(process.platform === 'win32')('acai:// on Linux', () => {
  const file = () => join(dir, 'data', 'applications', 'acai-url-handler.desktop')
  const appimage = () => ({ HOME: dir, XDG_DATA_HOME: join(dir, 'data'), XDG_DATA_DIRS: join(dir, 'system'), APPIMAGE: '/a b/Acai.AppImage', APPDIR: '/tmp/.mount_x' })
  const run = (env: Record<string, string> = appimage(), setDefault = vi.fn(async (_entry: string, _scheme: string) => {})) =>
    registerLinks({ env, exe: '/tmp/.mount_x/acai', setDefault }).then((result) => ({ result, asked: setDefault.mock.calls }))
  const install = () => {
    mkdirSync(join(dir, 'system', 'applications'), { recursive: true })
    writeFileSync(join(dir, 'system', 'applications', 'mimeinfo.cache'), '[MIME Cache]\ntext/plain=a.desktop;\nx-scheme-handler/acai=acai.desktop;\n')
  }

  it('registers an AppImage once, and again when it moved', async () => {
    expect(await run()).toEqual({ result: 'registered', asked: [['acai-url-handler.desktop', 'x-scheme-handler/acai']] })
    expect(readFileSync(file(), 'utf8')).toBe('[Desktop Entry]\nType=Application\nName=Açaí\nExec="/a b/Acai.AppImage" %U\nTryExec=/a b/Acai.AppImage\nTerminal=false\nNoDisplay=true\nMimeType=x-scheme-handler/acai;\n')
    expect(await run()).toEqual({ result: 'unchanged', asked: [] })
    expect((await run({ ...appimage(), APPIMAGE: '/c/Acai.AppImage' })).result).toBe('registered')
  })
  it('tries again at the next start when the system refused', async () => {
    await expect(run(appimage(), vi.fn(async () => { throw new Error('no') }))).rejects.toThrow('no')
    expect((await run()).result).toBe('registered')
  })
  it('leaves the links to an installed app, and to its package when it is the one running', async () => {
    await run()
    install()
    expect(await run()).toEqual({ result: 'installed', asked: [] })
    expect(existsSync(file())).toBe(false)
    const { APPIMAGE: _a, APPDIR: _d, ...deb } = appimage()
    expect(await run(deb)).toEqual({ result: 'installed', asked: [] })
    expect(existsSync(file())).toBe(false)
  })
})
