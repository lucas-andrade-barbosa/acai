import { homedir, hostname, release, type as osType, userInfo } from 'node:os'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import type { Ctx, MainModule } from '../../core/module'
import { mainWindow } from '../../core/window'
import { aboutModule, type AboutPorts } from './about'

/** every other feature folder (a glob leaves out the file it is written in) */
const others = import.meta.glob<MainModule>('../*/index.ts', { eager: true, import: 'default' })

const username = (): string => { try { return userInfo().username } catch { return '' } }

function electronPorts(_ctx: Ctx): AboutPorts {
  return {
    versions: () => ({
      app: `${app.getVersion()}${app.isPackaged ? '' : ' (development)'}`, electron: process.versions.electron, node: process.versions.node,
      os: `${osType()} ${release()} ${process.arch}`,
    }),
    modules: () => ['about', ...Object.values(others).map((m) => m.id)],
    async pickFile(defaultName) {
      const options = { defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: 'Text', extensions: ['txt'] }] }
      const window = mainWindow()
      const picked = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options))
      return picked.canceled ? null : picked.filePath || null
    },
    who: { home: homedir(), user: username(), host: hostname() },
    now: () => Date.now(),
  }
}

export default aboutModule(electronPorts)
