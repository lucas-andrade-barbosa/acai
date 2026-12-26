import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { app, shell } from 'electron'
import type { Ctx } from '../../core/module'
import { quiet } from '../../core/window'
import { updatesModule, type UpdatePorts } from './updates'

function electronPorts(ctx: Ctx): UpdatePorts {
  // demo and test runs only ever talk to a server on this computer, when given one
  const local = process.env.ACAI_UPDATES_URL
  const fakeApi = local && URL.canParse(local) && ['127.0.0.1', 'localhost'].includes(new URL(local).hostname) ? local : null
  return {
    api: ctx.fake ? fakeApi : 'https://api.github.com',
    fetch: (url, init) => fetch(url, init),
    version: app.getVersion(),
    platform: process.platform,
    dir: join(ctx.paths.userData, 'updates'),
    runInstaller(path) {
      // nothing gets installed on the computer a test runs on
      if (ctx.fake) return Promise.resolve()
      return new Promise((resolve, reject) => {
        // what electron-builder's installers take for an update: ours then asks nothing and opens the app again (build/installer.nsh)
        const child = spawn(path, ['--updated'], { detached: true, stdio: 'ignore' })
        child.once('error', reject)
        child.once('spawn', () => { child.unref(); resolve() })
      })
    },
    quit: () => { if (!ctx.fake) app.quit() },
    openPage: async (url) => { if (!quiet) await shell.openExternal(url) },
    firstLook: ctx.fake ? 0 : 60_000,
    now: () => Date.now(),
  }
}

export default updatesModule(electronPorts)
