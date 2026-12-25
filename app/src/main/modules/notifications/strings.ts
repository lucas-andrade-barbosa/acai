import type { MainLang } from '../../core/lang'

const pt = {
  meeting: 'Reunião', startsIn: (n: number) => (n === 1 ? 'Começa em 1 minuto' : `Começa em ${n} minutos`), startingNow: 'Está começando', joinAndRecord: 'Entrar e gravar', record: 'Gravar', takeNotes: 'Só anotar', prepare: 'Preparar',
  notesReady: 'Notas prontas', stopped: 'A gravação parou', openNote: 'Abrir a nota',
  automationFailed: 'Uma automação não conseguiu enviar', seeWhy: 'Abra o Açaí para ver o motivo.',
  testTitle: 'Aviso de teste', testBody: 'É assim que o Açaí avisa você.', openApp: 'Abrir o Açaí',
  askedTitle: 'Alguém pediu para parar de transcrever', askedBody: 'A gravação foi pausada. Abra o Açaí para decidir.',
  micLost: 'O microfone não está sendo gravado', systemLost: 'O som do computador não está sendo gravado',
  pausedTitle: 'Avisos pausados', pausedNext: (n: number) => (n === 1 ? 'Uma reunião começa em 1 minuto e não vai ser avisada.' : `Uma reunião começa em ${n} minutos e não vai ser avisada.`),
}
const en: typeof pt = {
  meeting: 'Meeting', startsIn: (n) => (n === 1 ? 'Starts in 1 minute' : `Starts in ${n} minutes`), startingNow: 'Starting now', joinAndRecord: 'Join and record', record: 'Record', takeNotes: 'Just take notes', prepare: 'Prepare',
  notesReady: 'Notes are ready', stopped: 'Recording stopped', openNote: 'Open note',
  automationFailed: 'An automation could not send', seeWhy: 'Open Açaí to see why.',
  testTitle: 'Test notification', testBody: 'This is how Açaí tells you things.', openApp: 'Open Açaí',
  askedTitle: 'Someone asked to stop transcribing', askedBody: 'The recording is paused. Open Açaí to decide.',
  micLost: 'Your microphone is not being recorded', systemLost: 'The computer sound is not being recorded',
  pausedTitle: 'Notifications paused', pausedNext: (n) => (n === 1 ? 'A meeting starts in 1 minute and will not be announced.' : `A meeting starts in ${n} minutes and will not be announced.`),
}
export const strings = (lang: MainLang): typeof pt => (lang === 'en' ? en : pt)
