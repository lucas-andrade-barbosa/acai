import { globalShortcut } from 'electron'
import type { Ctx } from '../../core/module'
import { shortcutsModule, type ShortcutPorts } from './shortcuts'

function electronPorts(ctx: Ctx): ShortcutPorts {
  // test and demo runs must not take keys away from the computer they run on
  if (ctx.fake) return { register: () => true, unregister: () => {} }
  return {
    register: (keys, run) => { try { return globalShortcut.register(keys, run) } catch { return false } },
    unregister: (keys) => globalShortcut.unregister(keys),
  }
}

export default shortcutsModule(electronPorts)
