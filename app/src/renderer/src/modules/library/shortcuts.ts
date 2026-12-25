import { fromEvent } from '@shared/accelerator'
import type { ShortcutInfo } from '@shared/contracts/shortcuts'
import type { Command } from '../../core/module'
import { isMac, mainKey } from '../../core/platform'

type Keys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> & { code?: string }
/** True when the keys pressed are the ones written as `Ctrl+Shift+N`, with Cmd for Ctrl on a Mac. */
export function pressed(shortcut: string, e: Keys): boolean {
  const parts = shortcut.toLowerCase().split('+')
  const key = parts.pop() || '+'
  // on a Mac Option makes a letter type something else
  const typed = isMac() && e.altKey && /^Key[A-Z]$/.test(e.code ?? '') ? e.code!.slice(3) : e.key
  return typed.toLowerCase() === key && mainKey(e) === parts.includes('ctrl') && e.shiftKey === parts.includes('shift') && e.altKey === parts.includes('alt') && !(isMac() ? e.ctrlKey : e.metaKey)
}
export const PALETTE = 'library.palette'
/** The commands whose keys the person chooses, with the chosen ones: the shortcuts' list has them under the command's id. */
export const chosenKeys = (commands: Command[], list: ShortcutInfo[]): Command[] => commands.map((command) => {
  const entry = list.find((s) => s.local && s.id === command.id)
  if (!entry) return command
  const { shortcut: _, ...rest } = command
  return { ...rest, chosen: true, ...(entry.state === 'on' && entry.keys ? { shortcut: entry.keys } : {}) }
})
const matching = (c: Command, e: Keys): boolean => !!c.shortcut && (c.chosen ? fromEvent(e as Parameters<typeof fromEvent>[0], isMac()) === c.shortcut : pressed(c.shortcut, e))
/** The command these keys start on this page. Plain keys are left to whatever has the focus. */
export const commandFor = (commands: Command[], e: Keys, path: string): Command | undefined =>
  e.ctrlKey || e.altKey || e.metaKey || /^f\d+$/i.test(e.key) ? commands.find((c) => matching(c, e) && (c.when?.(path) ?? true)) : undefined
/** The same, or null when it has to wait: behind an open dialog nothing starts, and with the palette open only its own keys work, to close it, and those of a command that goes over it. Quitting always works. */
export function started(commands: Command[], e: Keys, path: string, open: 'palette' | 'dialog' | null): Command | null | undefined {
  const command = commandFor(commands, e, path)
  return command && (!open || command.always || (open === 'palette' && (command.id === PALETTE || command.overPalette))) ? command : command && null
}
