import { Sparkle } from 'lucide-react'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { Button, Row, Section, toastError } from '../../ui'
import { Onboarding, onboarding } from './flow'

const again = () => void onboarding.restart().catch(toastError)

function Again() {
  const { t } = useT()
  return <Section title={t('onboarding.intro')}><Row label={t('onboarding.again')} hint={t('onboarding.again.hint')}><Button size="sm" onClick={again}>{t('onboarding.again.button')}</Button></Row></Section>
}

export default defineUi({
  id: 'onboarding',
  slots: { overlay: { order: 50, component: Onboarding } },
  settings: [{ id: 'first-steps', label: 'onboarding.page', icon: Sparkle, order: 90, group: 'app', component: Again, search: [], keywords: 'introdução introduction começar tutorial' }],
  strings: {
    'pt-BR': {
      'onboarding.page': 'Primeiros passos', 'onboarding.intro': 'Introdução', 'onboarding.again': 'Ver a introdução de novo', 'onboarding.again.hint': 'Idioma, teste de áudio, agenda, IA e a nota de exemplo.', 'onboarding.again.button': 'Ver de novo',
      'onboarding.progress': 'Passo {at} de {of}', 'onboarding.next': 'Continuar', 'onboarding.start': 'Começar a usar', 'onboarding.skipAll': 'Pular introdução', 'onboarding.later': 'Isto ainda não está disponível. Você pode configurar depois, em Configurações.',
      'onboarding.name': 'Seu nome (opcional)',
      'onboarding.language.title': 'Boas-vindas ao Açaí', 'onboarding.language.body': 'Ele anota suas reuniões sem colocar um robô na chamada. Em que idioma prefere usar?', 'onboarding.language': 'Idioma do aplicativo', 'onboarding.language.system': 'Igual ao sistema',
      'onboarding.audio.title': 'Teste o som', 'onboarding.audio.body': 'Ligue a gravação e faça um teste: o Açaí ouve o seu microfone e o som do computador. Nada do teste é guardado.',
      'onboarding.calendar.title': 'Sua agenda', 'onboarding.calendar.body': 'Com a agenda conectada, o Açaí avisa antes das reuniões e dá nome às notas.',
      'onboarding.ai.title': 'Quem escreve as notas', 'onboarding.ai.body': 'Escolha o serviço de IA que vai transformar a conversa em notas.',
      'onboarding.sample.title': 'Veja como fica', 'onboarding.sample.body': 'Uma reunião inventada, com anotações, resumo e transcrição. Apague quando quiser.', 'onboarding.sample.open': 'Abrir a nota de exemplo',
    },
    en: {
      'onboarding.page': 'First steps', 'onboarding.intro': 'Introduction', 'onboarding.again': 'See the introduction again', 'onboarding.again.hint': 'Language, audio test, calendar, AI and the sample note.', 'onboarding.again.button': 'See again',
      'onboarding.progress': 'Step {at} of {of}', 'onboarding.next': 'Continue', 'onboarding.start': 'Start using it', 'onboarding.skipAll': 'Skip introduction', 'onboarding.later': 'This is not available yet. You can set it up later in Settings.',
      'onboarding.name': 'Your name (optional)',
      'onboarding.language.title': 'Welcome to Açaí', 'onboarding.language.body': 'It takes notes of your meetings without putting a bot in the call. Which language do you prefer?', 'onboarding.language': 'App language', 'onboarding.language.system': 'Same as system',
      'onboarding.audio.title': 'Test the sound', 'onboarding.audio.body': 'Turn recording on and try it: Açaí listens to your microphone and to the computer. Nothing from the test is kept.',
      'onboarding.calendar.title': 'Your calendar', 'onboarding.calendar.body': 'With a calendar connected, Açaí reminds you before meetings and names the notes.',
      'onboarding.ai.title': 'Who writes the notes', 'onboarding.ai.body': 'Choose the AI service that will turn the conversation into notes.',
      'onboarding.sample.title': 'See how it looks', 'onboarding.sample.body': 'An invented meeting with notes, a summary and a transcript. Delete it whenever you like.', 'onboarding.sample.open': 'Open the sample note',
    },
  },
})
