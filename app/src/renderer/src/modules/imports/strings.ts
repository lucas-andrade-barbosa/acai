import type { Dict, Lang } from '../../core/i18n'

export const strings: Record<Lang, Dict> = {
  'pt-BR': {
    'imports.title': 'Importação', 'imports.choose': 'Importar áudio ou vídeo', 'imports.waiting': 'Na fila', 'imports.reading': 'Lendo o arquivo', 'imports.writing': 'Transcrevendo: {percent}%', 'imports.cancel': 'Cancelar a importação de {name}', 'imports.forget': 'Tirar {name} da lista',
    'imports.wait': '{why} Continua sozinha quando o serviço responder.', 'imports.keeps': '{why} O que já foi transcrito está na nota.',
    'imports.send.title': 'O som vai sair deste computador', 'imports.send.body': 'O serviço escolhido em Transcrição é {to}. O som dos arquivos será enviado para lá. Para transcrever sem enviar nada, escolha “Este computador” nas configurações.', 'imports.send.ok': 'Continuar',
    'error.import_failed': 'O arquivo não pôde ser importado.', 'error.import_missing': 'O arquivo não está mais no lugar.', 'error.import_unreadable': 'Este arquivo não tem um som que possa ser lido.', 'error.import_too_long': 'O arquivo tem mais de 6 horas de som, que é o limite.', 'error.import_stopped': 'A importação parou.', 'error.import_ask': 'Quem transcreve mudou, e o som deste arquivo iria para outro serviço. Ele espera você confirmar.', 'error.import_transcribing': 'Um arquivo está sendo transcrito. Espere terminar, ou cancele a importação no Início, e tente de novo.',
    'imports.interrupted': 'A restauração parou a importação de {names}. Se não estiver no Início, escolha o arquivo de novo.', 'error.import_gaps': 'Transcrito, mas o serviço não aceitou alguns trechos.',
  },
  en: {
    'imports.title': 'Import', 'imports.choose': 'Import audio or video', 'imports.waiting': 'Waiting', 'imports.reading': 'Reading the file', 'imports.writing': 'Transcribing: {percent}%', 'imports.cancel': 'Cancel the import of {name}', 'imports.forget': 'Take {name} off the list',
    'imports.wait': '{why} It goes on by itself when the service answers.', 'imports.keeps': '{why} What was already transcribed is in the note.',
    'imports.send.title': 'The sound will leave this computer', 'imports.send.body': 'The service chosen in Transcription is {to}. The sound of the files will be sent there. To transcribe without sending anything, choose “This computer” in the settings.', 'imports.send.ok': 'Continue',
    'error.import_failed': 'The file could not be imported.', 'error.import_missing': 'The file is not there any more.', 'error.import_unreadable': 'This file has no sound that can be read.', 'error.import_too_long': 'The file has more than 6 hours of sound, which is the limit.', 'error.import_stopped': 'The import stopped.', 'error.import_ask': 'What transcribes has changed, and the sound of this file would go to another service. It waits for you to confirm.', 'error.import_transcribing': 'A file is being transcribed. Wait for it to finish, or cancel the import on the home page, and try again.',
    'imports.interrupted': 'The restore stopped the import of {names}. If it is not on the home page, choose the file again.', 'error.import_gaps': 'Transcribed, but the service did not take some stretches.',
  },
}
