import type { MainLang } from '../../core/lang'

const pt = {
  open: 'Abrir o Açaí', newNote: 'Nova nota', record: 'Iniciar gravação', pause: 'Pausar gravação', resume: 'Retomar gravação', stop: 'Parar gravação',
  upcoming: 'Próximas reuniões', today: 'Hoje', tomorrow: 'Amanhã', now: 'Agora', meeting: 'Reunião', settings: 'Configurações', quit: 'Sair do Açaí',
  pauseHour: 'Pausar avisos por uma hora', pauseTomorrow: 'Pausar avisos até amanhã', pauseUntil: (time: string) => `Pausar avisos até ${time}`, resumeNotices: 'Voltar a avisar', pausedUntil: (time: string) => `Avisos pausados até ${time}`, pausedUntilTomorrow: (time: string) => `Avisos pausados até amanhã, ${time}`, checkUpdates: 'Procurar atualizações',
  recording: 'Açaí: gravando', paused: 'Açaí: gravação em pausa',
  quitTitle: 'Sair durante a gravação?', quitDetail: 'A gravação será encerrada e o que já foi gravado fica salvo na nota.', quitConfirm: 'Encerrar e sair', cancel: 'Continuar gravando',
  againTitle: 'Sair durante a transcrição?', againNote: 'uma nota', againDetail: 'O áudio de {note} está sendo transcrito de novo. Se você sair, será preciso começar outra vez.', againPaid: 'O serviço cobra de novo.', againConfirm: 'Sair', againCancel: 'Continuar',
  file: 'Arquivo', edit: 'Editar', view: 'Exibir', window: 'Janela', close: 'Fechar janela', minimize: 'Minimizar',
  undo: 'Desfazer', redo: 'Refazer', cut: 'Recortar', copy: 'Copiar', paste: 'Colar', pastePlain: 'Colar sem formatação', selectAll: 'Selecionar tudo',
  zoomIn: 'Aumentar zoom', zoomOut: 'Diminuir zoom', zoomReset: 'Tamanho original', fullScreen: 'Tela cheia',
  addWord: 'Adicionar ao dicionário', noSuggestions: 'Sem sugestões', copyLink: 'Copiar endereço do link',
  about: 'Sobre o Açaí', macSettings: 'Ajustes…', services: 'Serviços', hide: 'Ocultar o Açaí', hideOthers: 'Ocultar Outros', unhide: 'Mostrar Tudo', zoomWindow: 'Zoom', front: 'Trazer Tudo para a Frente',
}
const en: typeof pt = {
  open: 'Open Açaí', newNote: 'New note', record: 'Start recording', pause: 'Pause recording', resume: 'Resume recording', stop: 'Stop recording',
  upcoming: 'Upcoming meetings', today: 'Today', tomorrow: 'Tomorrow', now: 'Now', meeting: 'Meeting', settings: 'Settings', quit: 'Quit Açaí',
  pauseHour: 'Pause notifications for an hour', pauseTomorrow: 'Pause notifications until tomorrow', pauseUntil: (time) => `Pause notifications until ${time}`, resumeNotices: 'Resume notifications', pausedUntil: (time) => `Notifications paused until ${time}`, pausedUntilTomorrow: (time) => `Notifications paused until tomorrow, ${time}`, checkUpdates: 'Check for updates',
  recording: 'Açaí: recording', paused: 'Açaí: recording paused',
  quitTitle: 'Quit while recording?', quitDetail: 'The recording will stop. What was recorded so far stays in the note.', quitConfirm: 'Stop and quit', cancel: 'Keep recording',
  againTitle: 'Quit while transcribing?', againNote: 'a note', againDetail: 'The audio of {note} is being transcribed again. If you quit, it has to start over.', againPaid: 'The service charges again.', againConfirm: 'Quit', againCancel: 'Go on',
  file: 'File', edit: 'Edit', view: 'View', window: 'Window', close: 'Close window', minimize: 'Minimise',
  undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', pastePlain: 'Paste without formatting', selectAll: 'Select all',
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomReset: 'Actual size', fullScreen: 'Full screen',
  addWord: 'Add to dictionary', noSuggestions: 'No suggestions', copyLink: 'Copy link address',
  about: 'About Açaí', macSettings: 'Settings…', services: 'Services', hide: 'Hide Açaí', hideOthers: 'Hide Others', unhide: 'Show All', zoomWindow: 'Zoom', front: 'Bring All to Front',
}
export type Strings = typeof pt
export const strings = (lang: MainLang): Strings => (lang === 'en' ? en : pt)
