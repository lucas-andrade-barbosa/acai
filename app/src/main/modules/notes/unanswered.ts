import type { Lang } from '../../language'
import type { Unanswered } from './leaving'

const TEXT = {
  'pt-BR': {
    message: 'O Açaí não está respondendo e suas últimas mudanças podem não ter sido salvas',
    detail: 'Você pode esperar mais um pouco, para que sejam salvas, ou sair agora e perder o que digitou por último.', wait: 'Esperar', leave: 'Sair sem salvar',
  },
  en: {
    message: 'Açaí is not responding and your last changes may not be saved',
    detail: 'You can wait a little longer for them to be saved, or quit now and lose what you typed last.', wait: 'Wait', leave: 'Quit without saving',
  },
}

let tried = false
/** The system asks this one: the page that should is the one that hangs. */
export async function askUnanswered(lang: Lang, withdrawn: AbortSignal): Promise<Unanswered> {
  const [{ dialog }, { mainWindow, quiet, showMainWindow }] = await Promise.all([import('electron'), import('../../core/window')])
  if (withdrawn.aborted) return 'wait'
  // the page may be hanging in a window hidden in the tray
  showMainWindow()
  // nobody is there to answer in a test run: the page gets one more chance
  if (quiet) { const again = !tried; tried = true; return again ? 'wait' : 'leave' }
  const { message, detail, wait, leave } = TEXT[lang]
  const options = { type: 'warning' as const, title: 'Açaí', message, detail, buttons: [wait, leave], defaultId: 0, cancelId: 0, noLink: true, signal: withdrawn }
  const window = mainWindow()
  return (await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))).response === 1 ? 'leave' : 'wait'
}
