import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { BrowserWindow, clipboard, ClipboardItem, globalShortcut, powerMonitor, screen, shell, systemPreferences } from 'electron'
import { wayland } from '../../core/linux'
import type { Ctx } from '../../core/module'
import { loadPage, tellOnly, webPreferences } from '../../core/window'
import { allowsOneByOne, atLeast, macHelper, macVersion, paneLink } from '../../lib/mac-access'
import { micAccess, soundSession } from '../recording/capture'
import { dictationModule, whenBack, type DictationPorts } from './dictation'
import { Helper, linuxKeyboard, macKeyboard, windowsKeyboard, type Front, type HelperProcess, type Keyboard, type Run } from './keyboard'
import type { ClipboardPort } from './paste'

const SIZE = { width: 420, height: 72 }
/**
 * A Windows format that keeps what is written out of the clipboard history, the cloud clipboard and clipboard
 * watchers. Dictated text is put there only to be pasted, and what is given back afterwards was recorded when the
 * person copied it, or was kept out on purpose, as password managers do.
 */
export const PRIVATE_FORMAT = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"'
const item = (data: Record<string, string | Blob>): ClipboardItem =>
  new ClipboardItem(process.platform === 'win32' ? { ...data, [PRIVATE_FORMAT]: new Blob([new Uint8Array(4)]) } : data)
/** what can be put back after pasting */
/** text/uri-list is how Electron gives copied files */
const KEPT_TYPES = ['text/plain', 'text/html', 'image/png', 'text/uri-list']
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const runFor = (ms: number): Run => (file, args) => new Promise((resolve, reject) => execFile(file, args, { timeout: ms, windowsHide: true }, (error) => (error ? reject(error) : resolve())))

function powershell(script: string): HelperProcess {
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const lines = createInterface({ input: child.stdout })
  let exited: (() => void) | null = null
  const exit = () => { exited?.(); exited = null }
  child.on('error', exit)
  child.on('exit', exit)
  // writing to a process that just died must not take the app down
  child.stdin.on('error', exit)
  return {
    send: (line) => { child.stdin.write(`${line}\n`) },
    onLine: (fn) => { lines.on('line', fn) },
    onExit: (fn) => { exited = fn },
    // closing its input ends it; killing makes sure
    kill: () => { child.stdin.end(); child.kill() },
  }
}

/** The app's own small program tells; without it Electron knows whether the app may type anywhere at all, which newer systems allow one by one. */
const frontProgram = (ctx: Ctx) => async (): Promise<Front> => {
  const { code, out } = await macHelper(ctx.paths.resources)('front', 4_000)
  const [, keys, allowed] = /^(held|free) (yes|no|unknown)$/.exec(out.trim()) ?? []
  if (code === 0 && keys) return { held: keys === 'held', allowed: allowed === 'unknown' ? null : allowed === 'yes' }
  ctx.log.warn('the program in front is not known', { code })
  const some = systemPreferences.isTrustedAccessibilityClient(false)
  return { held: false, allowed: some && allowsOneByOne(macVersion()) ? null : some }
}

function macPorts(): NonNullable<DictationPorts['access']> {
  const version = macVersion()
  return {
    state: () => ({ mic: micAccess(), control: systemPreferences.isTrustedAccessibilityClient(false), controlPage: allowsOneByOne(version) ? 'override' : atLeast(version, 27) ? 'other' : 'accessibility' }),
    askMic: () => systemPreferences.askForMediaAccess('microphone'),
    async allow(what) {
      // asking puts the app on the list, where the person only has to turn it on
      if (what === 'control') systemPreferences.isTrustedAccessibilityClient(true)
      await shell.openExternal(paneLink(what === 'mic' ? 'microphone' : what, version))
    },
  }
}

function keyboardFor(ctx: Ctx): Keyboard {
  if (process.platform === 'win32') return windowsKeyboard(new Helper(() => powershell(join(ctx.paths.resources, 'dictation', 'keys.ps1'))))
  // long enough for the person to answer the question that macOS asks the first time
  if (process.platform === 'darwin') return macKeyboard(runFor(30_000), wait, frontProgram(ctx))
  return linuxKeyboard(runFor(5_000), wayland())
}

const systemClipboard: ClipboardPort = {
  async save() {
    const saved: Record<string, unknown> = {}
    for (const item of await clipboard.read()) {
      for (const type of item.types) if (KEPT_TYPES.includes(type) && !(type in saved)) saved[type] = await item.getType(type).catch(() => undefined)
    }
    return Object.fromEntries(Object.entries(saved).filter(([, value]) => value !== undefined))
  },
  async restore(snapshot) {
    if (!Object.keys(snapshot).length) { clipboard.clear(); return }
    const all = snapshot as Record<string, string | Blob>
    try { await clipboard.write([item(all)]) } catch (e) {
      // a list of files the system will not take back must not cost the rest
      const { 'text/uri-list': files, ...rest } = all
      if (files === undefined || !Object.keys(rest).length) throw e
      await clipboard.write([item(rest)])
    }
  },
  readText: () => clipboard.readText(),
  writeText: (text) => clipboard.write([item({ 'text/plain': text })]),
}

/** test and demo runs keep their own clipboard, send no keys and take none from the computer they run on */
function fakes(): Pick<DictationPorts, 'keyboard' | 'clipboard' | 'escape'> {
  let held = ''
  return {
    keyboard: { holdSupported: true, pasting: () => 'keys', preparing: () => false, start() {}, stop() {}, waitRelease: () => Promise.resolve('released'), target: () => Promise.resolve(null), mark: () => Promise.resolve(null), paste: () => Promise.resolve() },
    clipboard: { save: async () => ({ 'text/plain': held }), restore: async (s) => { held = String(s['text/plain'] ?? '') }, readText: async () => held, writeText: async (text) => { held = text } },
    escape: () => {},
  }
}

function overlayWindow(): DictationPorts['overlay'] {
  let win: BrowserWindow | null = null
  const create = (): BrowserWindow => {
    if (win && !win.isDestroyed()) return win
    const created = new BrowserWindow({
      ...SIZE, title: 'Açaí', frame: false, transparent: true, hasShadow: false, show: false,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true,
      // the program being dictated into keeps the keyboard
      focusable: false, alwaysOnTop: true,
      // it records while hidden or covered, in the one session that is allowed to reach the microphone
      webPreferences: { ...webPreferences, session: soundSession(), backgroundThrottling: false },
    })
    win = created
    tellOnly(created, (channel) => /^(app|dictation):/.test(channel))
    created.setAlwaysOnTop(true, 'screen-saver')
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    created.on('closed', () => { if (win === created) win = null })
    loadPage(created, '/dictation')
    return created
  }
  return {
    prepare: () => { create() },
    show() {
      const target = create()
      // bottom centre of the screen the person is working on
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      target.setBounds({ x: Math.round(area.x + (area.width - SIZE.width) / 2), y: area.y + area.height - SIZE.height - 32, ...SIZE })
      target.showInactive()
    },
    hide: () => { if (win && !win.isDestroyed()) win.hide() },
    close() { if (win && !win.isDestroyed()) win.destroy(); win = null },
  }
}

function electronPorts(ctx: Ctx): DictationPorts {
  let grabbed = false
  const real = (): Pick<DictationPorts, 'keyboard' | 'clipboard' | 'escape'> => ({
    keyboard: keyboardFor(ctx),
    clipboard: systemClipboard,
    escape(run) {
      if (grabbed) { globalShortcut.unregister('Escape'); grabbed = false }
      if (run) grabbed = globalShortcut.register('Escape', run)
    },
  })
  const onAway = (fn: () => void): void => { powerMonitor.on('lock-screen', fn); powerMonitor.on('suspend', fn) }
  const onBack = (fn: () => void): void => { whenBack(powerMonitor, fn) }
  return { platform: process.platform, overlay: overlayWindow(), onAway, onBack, wait, now: () => Date.now(), ...(ctx.fake ? fakes() : real()), ...(process.platform === 'darwin' && !ctx.fake ? { access: macPorts() } : {}) }
}

export default dictationModule(electronPorts)
