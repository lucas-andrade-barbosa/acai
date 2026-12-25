import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path/posix'
import type { LoginApi } from './login'

/** Files that start this app on Linux, as the Desktop Entry rules want them. Electron-free, so they are tested. */
type Env = Record<string, string | undefined>

/** A folder the person can move with a variable. The rules say to ignore one that is not absolute. */
export const xdgDir = (env: Env, name: 'XDG_CONFIG_HOME' | 'XDG_DATA_HOME', otherwise: string): string =>
  (env[name] && isAbsolute(env[name]) ? env[name] : join(env.HOME || homedir(), otherwise))

/**
 * The AppImage this app runs from, or null when it is installed. An app opened by another AppImage inherits the
 * variables of that one, so they count only when this program is inside the folder they name.
 */
export function appImage(env: Env, exe: string): string | null {
  const { APPIMAGE: file, APPDIR: dir } = env
  if (!file || !isAbsolute(file) || !dir) return null
  const real = (path: string): string => { try { return realpathSync(path) } catch { return path } }
  return real(exe).startsWith(real(dir) + sep) ? file : null
}

/** A text as the value of a key. */
const value = (text: string): string => text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\t', '\\t').replaceAll('\r', '\\r').replace(/^ /, '\\s')
const unvalue = (text: string): string => text.replace(/\\([\\ntrs])/g, (_m, c: string) => ({ '\\': '\\', n: '\n', t: '\t', r: '\r', s: ' ' })[c]!)

/**
 * The program and what follows it, for `Exec`. Quoted for the command, then once more as a value; `%` begins a field code.
 * A plain path stays without quotes: `xdg-open` does not understand them where there is no desktop it knows. One with `%` goes
 * through `env`: GNOME and systemd look for the program before they read the `%%`, and do not find it.
 */
export function execLine(program: string, ...rest: string[]): string {
  const literal = program.replaceAll('%', '%%')
  const command = /[\s"'\\><~|&;$*?#()`]/.test(program) ? `"${literal.replace(/["`$\\]/g, '\\$&')}"` : literal
  return [...(program.includes('%') ? ['env'] : []), value(command), ...rest].join(' ')
}
/** `TryExec`: when the program is gone, the entry counts as not there. */
export const startLines = (program: string, ...rest: string[]): string[] => [`Exec=${execLine(program, ...rest)}`, `TryExec=${value(program)}`]

const read = (file: string): string | null => { try { return readFileSync(file, 'utf8') } catch { return null } }
/** The desktops that let people switch an entry off without removing it write one of these. */
const isOff = (text: string): boolean => /^(Hidden\s*=\s*true|X-(GNOME|MATE)-Autostart-enabled\s*=\s*false)\s*$/im.test(text)
/** Starts something else and keeps everything the person or the system wrote. */
function restart(text: string, program: string, args: string[]): string {
  const kept = text.split('\n').filter((line) => !/^(Exec|TryExec)\s*=/.test(line))
  const head = kept.findIndex((line) => line.trim() === '[Desktop Entry]')
  kept.splice(head + 1, 0, ...startLines(program, ...args))
  return kept.join('\n')
}

export const autostartFile = (env: Env, id: string): string => join(xdgDir(env, 'XDG_CONFIG_HOME', '.config'), 'autostart', `${id}.desktop`)

/** What `writeLoginItem` needs, on the file that starts the app with the desktop. */
export function linuxLogin({ isPackaged, file, program }: { isPackaged: boolean; file: string; program: string }): LoginApi {
  return {
    isPackaged,
    get() {
      const text = read(file)
      return { launchItems: text === null ? [] : [{ enabled: !isOff(text) }] }
    },
    set({ openAtLogin, enabled = true, args = [] }) {
      if (!openAtLogin) return rmSync(file, { force: true })
      const before = read(file)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, !enabled && before !== null ? restart(before, program, args)
        : ['[Desktop Entry]', 'Type=Application', 'Name=Açaí', ...startLines(program, ...args), 'Terminal=false', 'X-GNOME-Autostart-enabled=true', ''].join('\n'))
    },
  }
}

/** An AppImage is a file people move and replace: the entry follows the one that runs, unless it starts an installed app that is still there. */
export function repairLogin({ isPackaged, file, program }: { isPackaged: boolean; file: string; program: string }, fake: boolean, exists: (path: string) => boolean = existsSync): void {
  if (!isPackaged || fake) return
  const text = read(file)
  if (text === null || isOff(text)) return
  const old = /^TryExec\s*=\s*(.*)$/m.exec(text)?.[1]
  if (old === undefined || unvalue(old) === program) return
  const installed = /^\/(opt|usr)\//.test(unvalue(old)) && !/\.appimage$/i.test(old)
  if (installed && exists(unvalue(old))) return
  writeFileSync(file, restart(text, program, /^Exec\s*=.*\s--hidden\s*$/m.test(text) ? ['--hidden'] : []))
}
