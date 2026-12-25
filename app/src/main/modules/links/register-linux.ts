import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path/posix'
import { appImage, startLines, xdgDir } from '../desktop/login-linux'

const ENTRY = 'acai-url-handler.desktop'
const SCHEME = 'x-scheme-handler/acai'

const read = (file: string): string => { try { return readFileSync(file, 'utf8') } catch { return '' } }

/** Whether an installed app opens `acai://`: the system keeps a list of who opens what beside the entries of each folder. */
function installed(env: Record<string, string | undefined>): boolean {
  const dirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(isAbsolute)
  return dirs.some((dir) => read(join(dir, 'applications', 'mimeinfo.cache')).split('\n')
    .some((line) => line.startsWith(`${SCHEME}=`) && line.slice(SCHEME.length + 1).split(';').some((id) => id && id !== ENTRY)))
}

export interface Registering { env: Record<string, string | undefined>; exe: string; setDefault(entry: string, scheme: string): Promise<void> }

/**
 * An installed app says in its own entry that it opens `acai://`, and nothing is done for it here. An AppImage is not installed:
 * it gets an entry nobody sees in the menus, which goes away once there is an installed app.
 */
export async function registerLinks({ env, exe, setDefault }: Registering): Promise<'registered' | 'unchanged' | 'installed'> {
  const dir = join(xdgDir(env, 'XDG_DATA_HOME', join('.local', 'share')), 'applications')
  const file = join(dir, ENTRY)
  const program = appImage(env, exe)
  if (!program || installed(env)) {
    rmSync(file, { force: true })
    return 'installed'
  }
  const text = ['[Desktop Entry]', 'Type=Application', 'Name=Açaí', ...startLines(program, '%U'), 'Terminal=false', 'NoDisplay=true', `MimeType=${SCHEME};`, ''].join('\n')
  if (read(file) === text) return 'unchanged'
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, text)
  // without the file, the next start tries again
  try { await setDefault(ENTRY, SCHEME) } catch (e) { rmSync(file, { force: true }); throw e }
  return 'registered'
}

export const xdgMime = (entry: string, scheme: string): Promise<void> => new Promise((resolve, reject) => {
  execFile('xdg-mime', ['default', entry, scheme], { timeout: 15_000 }, (e) => (e ? reject(e) : resolve()))
})
