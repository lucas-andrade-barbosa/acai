import { spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { AppError } from '@shared/contract'
import type { Command } from './index'

/** Runs a program's own sign-in in a window the person sees and types in. */
export function openTerminal(at: Command, args: string[], platform = process.platform): void {
  const line = [at.command, ...at.prefix, ...args]
  if (platform !== 'win32') throw new AppError('ai_terminal', `Run this in a terminal: ${line.join(' ')}`)
  const [first, ...rest] = line
  // by its whole path, both times: a `cmd.exe` lying in the program's folder would be run instead
  const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
  // the folder is where it starts and never part of the command: a name such as `R&D` would split it there
  spawn(cmd, ['/d', '/s', '/c', `"start "Açaí" "${cmd}" /k .\\${basename(first!)} ${rest.join(' ')}"`], { cwd: dirname(first!), detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
    .on('error', () => undefined)
    .unref()
}
