import { globalShortcut } from 'electron'
import { toElectron } from '@shared/accelerator'
import type { Ctx } from '../../core/module'
import { LINUX_KEYS, toConsole } from './defaults-linux'
import { shortcutsModule, type ShortcutPorts } from './shortcuts'

const own = process.platform === 'linux' ? { defaults: LINUX_KEYS, reserved: toConsole } : {}

function electronPorts(ctx: Ctx): ShortcutPorts {
  const mac = process.platform === 'darwin'
  // test and demo runs must not take keys away from the computer they run on
  if (ctx.fake) return { mac, register: () => true, unregister: () => {}, ...own }
  return {
    mac,
    register: (keys, run) => { try { return globalShortcut.register(toElectron(keys, mac), run) } catch { return false } },
    unregister: (keys) => globalShortcut.unregister(toElectron(keys, mac)),
    ...own,
  }
}

export default shortcutsModule(electronPorts)
