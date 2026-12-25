/** The texts that say something else on Linux, by the key every system uses. Read by `translate` in i18n.ts. */
export const linuxStrings: Record<'pt-BR' | 'en', Record<string, string>> = {
  'pt-BR': {
    // calls
    'calls.watch.hint': 'Para isso, o Açaí vê no sistema de som do computador quais programas usam o microfone. Ele não ouve nada, e essa informação não sai do computador.',
    'calls.blind': 'O sistema de som deste computador não informa quais programas usam o microfone, então o Açaí não percebe as chamadas. Você ainda pode gravar pelo botão.',
    'calls.ask.hint': 'Um aviso pequeno no canto de cima da tela, que some sozinho. Ele pode aparecer para quem vê a sua tela compartilhada.',
    'calls.setup.testing': 'A gravação no Linux ainda está em teste.',
    // sound and recording
    'audio.on.hint': 'A gravação no Linux ainda está em teste.',
    'audio.echoes': 'O sistema não remove o eco deste microfone. Com caixas de som, a voz dos outros pode ser ouvida por ele. Fones evitam isso.',
    'audio.privacy': 'Abrir configurações de som',
    'rec.problem.mic_denied': 'O sistema não deixa o Açaí usar o microfone. Confira as configurações de som do sistema.',
    'rec.problem.system_busy': 'O som do computador não pôde ser aberto. É preciso ter PipeWire ou PulseAudio. Só o microfone está sendo gravado.',
    'rec.problem.system_missing': 'O som do computador não foi encontrado. É preciso ter PipeWire ou PulseAudio. Só o microfone está sendo gravado.',
    'error.mic_denied': 'O sistema não deixa o Açaí usar o microfone.',
    'error.sound_stuck': 'O sistema de som não respondeu. Espere um pouco e tente de novo. Se continuar, reinicie o computador.',
    // screenshots and the recording icon
    'snapshots.body': 'Só a imagem que você escolher é guardada. Ela fica na nota, neste computador. O sistema pode pedir permissão em uma janela dele.',
    'error.snapshot_gone': 'Essa janela não pode mais ser vista. Ela pode ter sido fechada ou minimizada, ou o sistema não deu permissão.',
    'widget.hideFromSharing.hint': 'O Linux não oferece como esconder: o ícone, a transcrição e a barra aparecem no compartilhamento de tela.',
    // privacy
    'privacy.leaves.downloads': 'Downloads: o modelo de transcrição vem da Hugging Face. O primeiro é baixado sozinho, se você transcreve neste computador; outros, quando você pede. O dicionário do corretor vem do Google. O que você escreve não é enviado.',
    'privacy.lock.honest': 'O bloqueio esconde a tela do Açaí. Ele não criptografa os arquivos no disco: quem tiver acesso à sua conta neste computador ainda consegue abri-los. As automações que você ligou continuam enviando com o app bloqueado.',
    'privacy.lock.now.hint': 'O app também bloqueia ao abrir e quando o computador é suspenso.',
    // shortcuts
    'shortcuts.pressing': 'Use Ctrl, Alt ou a tecla Super junto com outra tecla.',
    'shortcuts.problem.invalid': 'Junte Ctrl, Alt ou a tecla Super a uma tecla.',
    'shortcuts.problem.altcode': 'Alt com o teclado numérico pode servir para digitar símbolos. Escolha outra.',
    // other programs
    'error.attachment_not_opened': 'O sistema não conseguiu abrir este arquivo. Salve uma cópia e abra com o programa que preferir.',
    'connectors.mail.all.program': 'Abre no programa que o sistema usa para e-mail. Se nada abrir, escolha outra opção em “Abrir em”.',
    'mcp.setup.command.hint': 'Cole no terminal. Ele pede a chave: copie em "Só a chave" e cole. Assim ela não fica no histórico do terminal.',
    'error.ai_program_old': 'Essa versão do Claude Code é antiga. No terminal, rode claude update e tente de novo.',
    'ai.outdated.either': 'Para usar {names}, rode claude update no terminal.',
    'about.updates.problem.no_installer': 'Esta versão não traz um instalador para este sistema. Baixe pela página da versão.',
  },
  en: {
    // calls
    'calls.watch.hint': 'For this, Açaí sees in the computer’s sound system which programs use the microphone. It hears nothing, and this never leaves the computer.',
    'calls.blind': 'This computer’s sound system does not tell which programs use the microphone, so calls are not noticed. You can still record with the button.',
    'calls.ask.hint': 'A small notice in the top corner of the screen. It goes away by itself. People you share your screen with may see it.',
    'calls.setup.testing': 'Recording on Linux is still being tested.',
    // sound and recording
    'audio.on.hint': 'Recording on Linux is still being tested.',
    'audio.echoes': 'The system does not remove the echo for this microphone. With loudspeakers it may hear the others too. Headphones avoid that.',
    'audio.privacy': 'Open sound settings',
    'rec.problem.mic_denied': 'The system does not let Açaí use the microphone. Check the system’s sound settings.',
    'rec.problem.system_busy': 'The computer sound could not be opened. It needs PipeWire or PulseAudio. Only the microphone is being recorded.',
    'rec.problem.system_missing': 'The computer sound was not found. It needs PipeWire or PulseAudio. Only the microphone is being recorded.',
    'error.mic_denied': 'The system does not let Açaí use the microphone.',
    'error.sound_stuck': 'The sound system did not answer. Wait a moment and try again. If it keeps happening, restart the computer.',
    // screenshots and the recording icon
    'snapshots.body': 'Only the picture you choose is kept. It stays in the note, on this computer. The system may ask for permission in a window of its own.',
    'error.snapshot_gone': 'That window can no longer be seen. It may have been closed or minimised, or the system did not give permission.',
    'widget.hideFromSharing.hint': 'Linux offers no way to hide it: the icon, the transcript and the bar do appear in screen sharing.',
    // privacy
    'privacy.leaves.downloads': 'Downloads: the transcription model comes from Hugging Face. The first one is downloaded by itself, if you transcribe on this computer; others, when you ask. The spelling dictionary comes from Google. What you write is not sent.',
    'privacy.lock.honest': 'The lock hides the Açaí screen. It does not encrypt the files on disk: anyone with access to your account on this computer can still open them. Automations you turned on keep sending while the app is locked.',
    'privacy.lock.now.hint': 'The app also locks when it opens and when the computer is suspended.',
    // shortcuts
    'shortcuts.pressing': 'Use Ctrl, Alt or the Super key together with another key.',
    'shortcuts.problem.invalid': 'Put Ctrl, Alt or the Super key together with a key.',
    'shortcuts.problem.altcode': 'Alt with the number pad may be used to type symbols. Choose another one.',
    // other programs
    'error.attachment_not_opened': 'The system could not open this file. Save a copy and open it with the program you prefer.',
    'connectors.mail.all.program': 'It opens in the program the system uses for e-mail. If nothing opens, choose another option in “Open in”.',
    'mcp.setup.command.hint': 'Paste it into the terminal. It asks for the key: copy it with "Only the key" and paste. That keeps it out of the terminal’s history.',
    'error.ai_program_old': 'This version of Claude Code is too old. In a terminal, run claude update and try again.',
    'ai.outdated.either': 'To use {names}, run claude update in a terminal.',
    'about.updates.problem.no_installer': 'This version has no installer for this system. Get it from the release page.',
  },
}
