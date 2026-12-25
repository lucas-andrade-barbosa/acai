/** What has to be there before the rest of the app: the folder of its data, the log, and what an error nobody caught does. */
import { join } from 'node:path'
import { app, dialog } from 'electron'
import { mainLang } from './lang'
import { again } from './linux'
import { loggedTo, logger, logTo } from './log'
import { catchUncaught, safeError, UNCAUGHT_TEXT, uncaughtHandler, type Phase } from './uncaught'

if (process.env.ACAI_USER_DATA) app.setPath('userData', process.env.ACAI_USER_DATA)
else app.setPath('userData', join(app.getPath('appData'), app.isPackaged ? 'Acai' : 'Acai Dev'))
try { logTo(join(app.getPath('userData'), 'logs', 'main.log')) } catch { /* the message then does not speak of a log */ }

const log = logger('main')
/** a test run has nobody to answer */
const quiet = process.env.ACAI_BACKGROUND === '1'
/** Where the app is, and the language chosen in it once the settings can be read. */
export const now: { phase: Phase; language(): unknown } = { phase: 'starting', language: () => undefined }

const text = () => {
  let chosen: unknown
  try { chosen = now.language() } catch { /* the settings may be what failed */ }
  return UNCAUGHT_TEXT[mainLang(chosen, app.getLocale() || Intl.DateTimeFormat().resolvedOptions().locale)]
}

/** Says so, and ends: there is no window, so staying would be an app nobody sees. */
function cannotStart(): void {
  try {
    const { noStart, noStartDetail, noStartLog } = text(), file = loggedTo()
    if (!quiet) dialog.showErrorBox(noStart, file ? `${noStartDetail} ${noStartLog}\n${file}` : noStartDetail)
  } finally {
    // this early Chromium is still starting, and taking it down in an orderly way can crash or hang on Windows; there is nothing to save yet
    if (process.platform === 'win32') process.kill(process.pid, 'SIGKILL') // ends with code 1
    app.exit(1)
  }
}

/** What the start itself waits for has failed. */
export function failedToStart(e: unknown): void { log.error('failed to start', safeError(e)); cannotStart() }

function tell(): void {
  if (quiet) return
  void (async () => {
    const { wrong, wrongDetail, goOn, restart } = text()
    // no parent window: nothing waits for the answer and nothing is held up by it
    const { response } = await dialog.showMessageBox({ type: 'warning', title: 'Açaí', message: wrong, detail: wrongDetail, buttons: [goOn, restart], defaultId: 0, cancelId: 0, noLink: true })
    if (response !== 1) return
    app.relaunch(again(process.argv.slice(1).filter((a) => a !== '--hidden' && !/^acai:/i.test(a))))
    // the usual way out, which saves what is to be saved
    app.quit()
  })().catch((e) => log.warn('could not say that something went wrong', safeError(e)))
}

catchUncaught(process, uncaughtHandler({ phase: () => now.phase, now: () => Date.now(), log: (m, d) => log.error(m, d), tell, cannotStart }))
