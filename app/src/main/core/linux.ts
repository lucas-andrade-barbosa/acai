/** What only Linux needs before and around the rest of the app. Everything here does nothing on another system. */
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { appImage } from '../modules/desktop/login-linux'

type Env = Record<string, string | undefined>
const linux = process.platform === 'linux'

export const wayland = (env: Env = process.env): boolean => env.XDG_SESSION_TYPE === 'wayland' || (!env.XDG_SESSION_TYPE && !!env.WAYLAND_DISPLAY)

/**
 * Whether this start has to be done again through XWayland. Under Wayland itself a program can neither place its windows nor keep
 * one above the others, which is all that the recording icon does. A computer without XWayland has no DISPLAY and stays as it is.
 */
export const needsX11 = (env: Env, switched: boolean): boolean => wayland(env) && !!env.DISPLAY && !switched

/** Electron writes the switch itself on Wayland, so only what the app was started with counts. */
export const chosen = (argv: string[]): boolean => argv.some((a) => a.startsWith('--ozone-platform='))

/** An AppImage runs from a folder that goes away with it: what is started again is the file itself. */
export function again(args: string[], env: Env = process.env, exe = process.execPath): { args: string[]; execPath?: string } {
  const file = linux ? appImage(env, exe) : null
  return { args, ...(file ? { execPath: file } : {}) }
}

/** Starts the app again through XWayland, when it has to be; true when this process is on its way out. The switch is read before any code of the app runs. */
export function throughX11(): boolean {
  if (!linux || !app.isPackaged || process.env.ACAI_BACKGROUND === '1' || !needsX11(process.env, chosen(process.argv))) return false
  app.releaseSingleInstanceLock()
  app.relaunch(again([...process.argv.slice(1), '--ozone-platform=x11']))
  app.exit(0)
  return true
}

/** The sound page of the desktop in use, or the mixer many others come with. */
export async function openSoundSettings(): Promise<void> {
  const tries: [string, string[]][] = [['gnome-control-center', ['sound']], ['systemsettings', ['kcm_pulseaudio']], ['cinnamon-settings', ['sound']], ['pavucontrol', []]]
  const desktop = process.env.XDG_CURRENT_DESKTOP ?? ''
  if (/kde/i.test(desktop)) tries.unshift(tries.splice(1, 1)[0]!)
  for (const [program, args] of tries) {
    const opened = await new Promise<boolean>((done) => {
      const child = spawn(program, args, { detached: true, stdio: 'ignore' })
      child.once('error', () => done(false)).once('spawn', () => { child.unref(); done(true) })
    })
    if (opened) return
  }
  throw new Error('no program to change the sound settings was found')
}
