import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { normalize } from '@shared/accelerator'

vi.mock('electron', () => ({ app: {} }))
const { again, chosen, needsX11, wayland } = await import('@main/core/linux')
const { LINUX_KEYS, toConsole } = await import('@main/modules/shortcuts/defaults-linux')

describe('the app on Linux', () => {
  it('goes through XWayland only when the session is Wayland and offers it', () => {
    expect(needsX11({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' }, false)).toBe(true)
    expect(needsX11({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }, false)).toBe(true)
    expect(chosen(['/opt/Acai/acai', '--hidden'])).toBe(false)
    expect(chosen(['/opt/Acai/acai', '--ozone-platform=x11'])).toBe(true)
    // started again already, or by someone who chose
    expect(needsX11({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' }, true)).toBe(false)
    expect(needsX11({ XDG_SESSION_TYPE: 'wayland' }, false)).toBe(false)
    expect(needsX11({ XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }, false)).toBe(false)
    expect(wayland({ XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'left-behind' })).toBe(false)
  })
  it.runIf(process.platform === 'linux')('starts its own AppImage again, and not the one that opened it', () => {
    const env = { APPIMAGE: '/apps/Acai.AppImage', APPDIR: '/tmp/.mount_a' }
    expect(again(['--x'], env, '/tmp/.mount_a/acai')).toEqual({ args: ['--x'], execPath: '/apps/Acai.AppImage' })
    expect(again(['--x'], env, '/opt/Acai/acai')).toEqual({ args: ['--x'] })
  })
  it('offers no shortcut that leaves the desktop for a text console', () => {
    expect(toConsole('Ctrl+Alt+F9')).toBe(true)
    expect(toConsole('Ctrl+Alt+F13')).toBe(false)
    expect(toConsole('Ctrl+Shift+F9')).toBe(false)
    const keys = Object.values(LINUX_KEYS)
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) { expect(toConsole(k)).toBe(false); expect(normalize(k)).toBe(k) }
    // every default the others have on those keys has another one here
    const code = ['shortcuts/shortcuts.ts', 'widget/widget.ts', 'dictation/dictation.ts'].map((f) => readFileSync(join(import.meta.dirname, '../src/main/modules', f), 'utf8')).join('\n')
    for (const [, id, theirs] of code.matchAll(/add\(\{ id: '(\w+)'[^}]*?keys: '([^']+)'/g)) if (toConsole(theirs!)) expect(LINUX_KEYS[id!], id).toBeTruthy()
  })
  it('builds the same speech engine as Windows', () => {
    const [windows, linux] = ['speech-build.mjs', 'speech-build-linux.mjs'].map((f) => readFileSync(join(import.meta.dirname, '../scripts', f), 'utf8'))
    for (const what of [/COMMIT = '(\w+)'/, /sha256: '(\w+)'/, /url: '([^']+)'/, /patch of (\[[^\]]+\])/]) expect(what.exec(linux!)?.[1]).toBe(what.exec(windows!)?.[1])
  })
})
