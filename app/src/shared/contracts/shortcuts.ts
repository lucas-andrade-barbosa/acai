import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

export interface ShortcutInfo {
  id: string
  /** translation key */
  label: string
  keys: string | null
  defaultKeys: string | null
  /** `taken`: the system refused it, usually because another program has it */
  state: 'on' | 'off' | 'taken'
  /** translation key of the shortcut of this app that holds the combination, when `taken` is our own doing */
  by?: string
  /** works only with the app's window in front: the system is not asked for it */
  local?: boolean
}
export type SetResult = { ok: true } | { ok: false; reason: 'used' | 'reserved' | 'invalid' | 'taken' | 'altcode'; by?: string }

export const shortcutsContract = defineContract('shortcuts', {
  list: method(noInput).returns<ShortcutInfo[]>(),
  set: method(z.object({ id: z.string(), keys: z.string().max(60).nullable() })).returns<SetResult>(),
  reset: method(z.object({ id: z.string() })).returns<SetResult>(),
  /** lets the combination reach the page while the person is pressing a new one */
  pause: method(z.object({ on: z.boolean() })).returns<void>(),
}, {} as { changed: null })
