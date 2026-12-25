import { z } from 'zod'
import { blocksAltCodes, isReserved, normalize } from '@shared/accelerator'
import { shortcutsContract, type SetResult, type ShortcutInfo } from '@shared/contracts/shortcuts'
import { defineModule, type Ctx, type MainModule } from '../../core/module'

export interface Shortcut {
  id: string
  /** translation key, shown in settings */
  label: string
  keys: string | null
  run(): void
  /** heard by the app's own window, so the system never takes it from other programs; `run` is then not used */
  local?: boolean
}
/** what the window and the app's menu already do with these */
const WINDOW_KEYS = new Set(['Ctrl+[', 'Ctrl+]', 'Ctrl+,', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0', 'Ctrl+Shift+N', 'Ctrl+K', 'Ctrl+Shift+F'])
/** defaults that macOS keeps for itself, and what a Mac has instead */
const MAC_DEFAULTS: Record<string, string> = { 'Ctrl+Alt+Space': 'Ctrl+Shift+Space' }
export interface ShortcutsService {
  /** offers a global shortcut; call from `start` */
  add(shortcut: Shortcut): void
  /** takes a shortcut back, for a feature the person switched off; what they chose for it is remembered */
  remove(id: string): void
  /** what the person chose, null when switched off; on a Mac `Ctrl` in it is Cmd, as `@shared/accelerator` says */
  keys(id: string): string | null
}
declare module '../../core/module' { interface Services { shortcuts: ShortcutsService } }

export interface ShortcutPorts {
  mac?: boolean
  /** false when the system refuses, usually because another program holds the combination */
  register(keys: string, run: () => void): boolean
  unregister(keys: string): void
  /** first choices that take the place of the usual ones on this system, by id */
  defaults?: Record<string, string>
  /** combinations the system answers itself, whoever asks for them */
  reserved?(keys: string): boolean
}

export function shortcutsModule(createPorts: (ctx: Ctx) => ShortcutPorts): MainModule {
  const registered = new Set<string>()
  let ports: ShortcutPorts | undefined
  let begin = (): void => {}
  const release = () => { for (const keys of registered) ports?.unregister(keys); registered.clear() }
  return defineModule({
    id: 'shortcuts',
    settings: { 'shortcuts.keys': z.record(z.string(), z.string().nullable()).default({}) },
    setup(ctx) {
      const system = createPorts(ctx)
      const mac = !!system.mac
      ports = system
      const all = new Map<string, Shortcut>()
      const refused = new Set<string>()
      let paused = false

      const chosen = (): Record<string, string | null> => ctx.settings.get('shortcuts.keys')
      const keysOf = (s: Shortcut): string | null => (s.id in chosen() ? chosen()[s.id]! : s.keys)
      /** chosen on another system, where it was free, and brought to a Mac */
      const unfit = (keys: string): boolean => mac && (isReserved(keys, mac) || blocksAltCodes(keys, mac))
      const apply = () => {
        release()
        refused.clear()
        if (!paused) {
          for (const s of all.values()) {
            const keys = keysOf(s)
            if (!keys || s.local) continue
            if (unfit(keys)) { refused.add(s.id); continue }
            const run = () => { try { s.run() } catch (e) { ctx.log.error(`shortcut ${s.id} failed`, e) } }
            // a second shortcut on the same keys (two defaults colliding) stays off
            if (!registered.has(keys) && system.register(keys, run)) registered.add(keys)
            else refused.add(s.id)
          }
          // the window's own come after: a global one on the same keys never reaches the page
          const held = new Set(registered)
          for (const s of all.values()) {
            const keys = keysOf(s)
            if (!keys || !s.local) continue
            if (held.has(keys) || unfit(keys)) refused.add(s.id)
            else held.add(keys)
          }
        }
        ctx.broadcast(shortcutsContract, 'changed', null)
      }
      const list = (): ShortcutInfo[] => [...all.values()].map((s) => {
        const keys = keysOf(s)
        const taken = !!keys && refused.has(s.id)
        // two of ours on the same keys: the one that got them is named, so no other program is blamed
        const by = taken ? [...all.values()].find((o) => o.id !== s.id && !refused.has(o.id) && keysOf(o) === keys)?.label : undefined
        return { id: s.id, label: s.label, keys, defaultKeys: s.keys, state: !keys ? 'off' : taken ? 'taken' : 'on', ...(by ? { by } : {}), ...(s.local ? { local: true } : {}) }
      })
      const set = (id: string, keys: string | null): SetResult => {
        const shortcut = all.get(id)
        if (!shortcut) return { ok: false, reason: 'invalid' }
        let next: string | null = null
        if (keys !== null) {
          next = normalize(keys)
          if (!next) return { ok: false, reason: 'invalid' }
          if (isReserved(next, mac) || system.reserved?.(next)) return { ok: false, reason: 'reserved' }
          if (blocksAltCodes(next, mac)) return { ok: false, reason: 'altcode' }
          const other = [...all.values()].find((s) => s.id !== id && keysOf(s) === next)
          if (other) return { ok: false, reason: 'used', by: other.label }
          // asked of the system before anything is let go: a combination another program holds must not take the
          // place of one that works
          if (shortcut.local) {
            if (WINDOW_KEYS.has(next)) return { ok: false, reason: 'reserved' }
          } else if (!registered.has(next)) {
            if (!system.register(next, () => {})) return { ok: false, reason: 'taken' }
            system.unregister(next)
          }
        }
        ctx.settings.set('shortcuts.keys', { ...chosen(), [id]: next })
        apply()
        return { ok: true }
      }

      ctx.provide('shortcuts', {
        add: (shortcut) => { all.set(shortcut.id, { ...shortcut, keys: system.defaults?.[shortcut.id] ?? (mac && shortcut.keys ? MAC_DEFAULTS[shortcut.keys] : undefined) ?? shortcut.keys }); apply() },
        remove: (id) => { if (all.delete(id)) apply() },
        keys: (id) => { const s = all.get(id); return s ? keysOf(s) : null },
      })
      ctx.handle(shortcutsContract, {
        list,
        set: ({ id, keys }) => set(id, keys),
        reset: ({ id }): SetResult => {
          const shortcut = all.get(id)
          if (!shortcut) return { ok: false, reason: 'invalid' }
          if (shortcut.keys === null) return set(id, null)
          const result = set(id, shortcut.keys)
          if (result.ok) { const { [id]: _, ...rest } = chosen(); ctx.settings.set('shortcuts.keys', rest) }
          return result
        },
        pause: ({ on }) => { paused = on; apply() },
      })

      begin = () => {
        // Windows reads AltGr as Ctrl+Alt: a default on a letter would take characters away from some keyboards
        const desktop = () => ctx.use('desktop')
        const run = (work: () => unknown) => () => { void Promise.resolve().then(work).catch((e) => ctx.log.error('shortcut failed', e)) }
        const add = ctx.use('shortcuts').add
        add({ id: 'record', label: 'shortcuts.record', keys: 'Ctrl+Alt+F9', run: run(() => desktop().toggleRecording()) })
        add({ id: 'show', label: 'shortcuts.show', keys: 'Ctrl+Alt+F10', run: run(() => desktop().show()) })
        add({ id: 'newNote', label: 'shortcuts.newNote', keys: null, run: run(() => desktop().newNote()) })
      }
    },
    start() { begin() },
    stop() { release() },
  })
}
