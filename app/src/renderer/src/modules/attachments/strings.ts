import type { Dict, Lang } from '../../core/i18n'

export const strings: Record<Lang, Dict> = {
  'pt-BR': {
    'attachments.add': 'Anexar arquivo', 'attachments.list': 'Arquivos anexados', 'attachments.file': 'Arquivo {name}, {size}', 'attachments.adding': 'Anexando…',
    'attachments.open': 'Abrir', 'attachments.save': 'Salvar uma cópia', 'attachments.remove': 'Excluir arquivo', 'attachments.saved': 'Cópia salva.',
    'attachments.remove.ask': 'Excluir "{name}"?', 'attachments.remove.body': 'O arquivo é apagado do Açaí para sempre. O original, se ainda existir no seu computador, não muda.',
    'attachments.asks': 'Abrir "{name}"?', 'attachments.asks.kind': 'Este é um arquivo do tipo {ending}.', 'attachments.asks.noKind': 'O nome deste arquivo não diz de que tipo ele é.', 'attachments.asks.yes': 'Abrir mesmo assim',
    'attachments.asks.body': 'Só imagens, PDF, textos, áudios, vídeos e documentos do Office sem macros abrem direto. Outros tipos podem instalar programas ou mudar o seu computador. Abra só se você confia em quem o enviou.',
    'error.attachment_not_opened': 'O Windows não conseguiu abrir este arquivo. Salve uma cópia e abra com o programa que preferir.', 'error.attachment_not_opened.onMac': 'O macOS não conseguiu abrir este arquivo. Salve uma cópia e abra com o programa que preferir.',
    'error.attachment_folder': '"{name}" é uma pasta. Só arquivos podem ser anexados.', 'error.attachment_gone': '"{name}" não está mais onde estava. Ele pode ter sido movido, renomeado ou excluído.',
    'error.attachment_unreadable': 'Não foi possível ler "{name}". Ele pode ter mudado ou estar em uso por outro programa.', 'error.attachment_too_big.named': '"{name}" é grande demais. O limite é 25 MB por arquivo.',
    'error.disk_full.named': 'Não há espaço no disco para "{name}". Libere espaço e tente de novo.',
  },
  en: {
    'attachments.add': 'Attach a file', 'attachments.list': 'Attached files', 'attachments.file': 'File {name}, {size}', 'attachments.adding': 'Attaching…',
    'attachments.open': 'Open', 'attachments.save': 'Save a copy', 'attachments.remove': 'Delete file', 'attachments.saved': 'Copy saved.',
    'attachments.remove.ask': 'Delete "{name}"?', 'attachments.remove.body': 'The file is deleted from Açaí for good. The original does not change, if it is still on your computer.',
    'attachments.asks': 'Open "{name}"?', 'attachments.asks.kind': 'This is a {ending} file.', 'attachments.asks.noKind': 'The name of this file does not say what kind it is.', 'attachments.asks.yes': 'Open anyway',
    'attachments.asks.body': 'Only pictures, PDF, text, sound, video and Office documents without macros open right away. Other kinds can install programs or change your computer. Open it only if you trust who sent it.',
    'error.attachment_not_opened': 'Windows could not open this file. Save a copy and open it with the program you prefer.', 'error.attachment_not_opened.onMac': 'macOS could not open this file. Save a copy and open it with the program you prefer.',
    'error.attachment_folder': '"{name}" is a folder. Only files can be attached.', 'error.attachment_gone': '"{name}" is no longer where it was. It may have been moved, renamed or deleted.',
    'error.attachment_unreadable': '"{name}" could not be read. It may have changed or be in use by another program.', 'error.attachment_too_big.named': '"{name}" is too big. The limit is 25 MB per file.',
    'error.disk_full.named': 'There is no room on the disk for "{name}". Free some space and try again.',
  },
}
