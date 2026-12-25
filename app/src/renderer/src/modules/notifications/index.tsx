import { Bell } from 'lucide-react'
import { activePause } from '@shared/pause'
import { notificationsContract } from '@shared/contracts/notifications'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useSetting } from '../../core/settings'
import { Button, Input, Row, Section, Select, Switch, toast, toastError } from '../../ui'

const notifications = client(notificationsContract)

function Toggle({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const { t } = useT()
  const [value, set] = useSetting<boolean>(name)
  return <Row label={t(label)} {...(hint ? { hint: t(hint) } : {})}><Switch label={t(label)} checked={!!value} onChange={set} /></Row>
}

function Time({ name, label }: { name: string; label: string }) {
  const { t } = useT()
  const [value, set] = useSetting<string>(name)
  return <Row label={t(label)}><Input type="time" aria-label={t(label)} value={value ?? ''} onChange={(e) => { if (e.target.value) set(e.target.value) }} className="w-28" /></Row>
}

function Notifications() {
  const { t, lang } = useT()
  const [before, setBefore] = useSetting<number>('notifications.minutesBefore')
  const [meeting] = useSetting<boolean>('notifications.meetingStart')
  const [atLogin, setAtLogin] = useSetting<boolean>('desktop.openAtLogin')
  const [pausedUntil, setPausedUntil] = useSetting<number | null>('notifications.pausedUntil')
  const [quietOn] = useSetting<boolean>('notifications.quiet')
  const paused = activePause(pausedUntil, Date.now())
  const test = () => notifications.test().then(({ shown }) => toast(t(shown ? 'notifications.test.sent' : 'notifications.test.blocked')), toastError)
  return (
    <>
      <Section title={t('notifications.what')}>
        {paused !== null && <Row label={t('notifications.paused', { when: new Date(paused).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) })} hint={t('notifications.paused.hint')}>
          <Button size="sm" onClick={() => setPausedUntil(null)}>{t('notifications.resume')}</Button>
        </Row>}
        {/* reminders come from the app itself, so after a restart there are none until it is open */}
        <Row label={t('notifications.atLogin')} hint={t(atLogin ? 'notifications.atLogin.on' : 'notifications.atLogin.off')}><Switch label={t('notifications.atLogin')} checked={!!atLogin} onChange={setAtLogin} /></Row>
        <Toggle name="notifications.meetingStart" label="notifications.meetingStart" hint="notifications.meetingStart.hint" />
        {meeting && <Row label={t('notifications.before')}><Select label={t('notifications.before')} value={String(before)} onChange={(v) => setBefore(Number(v))}
          options={[0, 1, 2, 5, 10].map((n) => ({ value: String(n), label: n === 0 ? t('notifications.atStart') : t('notifications.minutes', { n }) }))} /></Row>}
        <Toggle name="notifications.notesReady" label="notifications.notesReady" />
        <Toggle name="notifications.recordingStopped" label="notifications.recordingStopped" hint="notifications.recordingStopped.hint" />
        <Toggle name="notifications.automationFailed" label="notifications.automationFailed" hint="notifications.automationFailed.hint" />
      </Section>
      <Section title={t('notifications.quiet')}>
        <Toggle name="notifications.quiet" label="notifications.quiet.on" hint="notifications.quiet.hint" />
        {quietOn && <><Time name="notifications.quietFrom" label="notifications.quiet.from" /><Time name="notifications.quietTo" label="notifications.quiet.to" /></>}
      </Section>
      <Button onClick={() => void test()}>{t('notifications.test')}</Button>
    </>
  )
}

export default defineUi({
  id: 'notifications',
  settings: [{ id: 'notifications', label: 'notifications.page', icon: Bell, order: 7, group: 'app', component: Notifications, keywords: 'notificação notification aviso alerta alert' }],
  strings: {
    'pt-BR': {
      'notifications.page': 'Avisos', 'notifications.atLogin': 'Abrir o Açaí junto com o computador', 'notifications.atLogin.off': 'Os avisos só chegam com o Açaí aberto: depois de reiniciar o computador, nada avisa até você abrir.', 'notifications.atLogin.on': 'Os avisos só chegam com o Açaí aberto, e ele abre junto com o computador.', 'notifications.paused': 'Avisos pausados até {when}', 'notifications.resume': 'Voltar a avisar', 'notifications.what': 'Avisar quando', 'notifications.meetingStart': 'Uma reunião estiver para começar', 'notifications.meetingStart.hint': 'Reuniões da agenda com link ou outras pessoas.', 'notifications.before': 'Com quanta antecedência', 'notifications.atStart': 'Na hora', 'notifications.minutes': '{n} {n|minuto|minutos} antes',
      'notifications.notesReady': 'As notas ficarem prontas', 'notifications.recordingStopped': 'A gravação parar sozinha', 'notifications.recordingStopped.hint': 'Por silêncio (pergunta depois de 10 minutos sem som e para após mais 10 sem resposta; o tempo muda em Áudio), no fim da chamada, por suspensão do computador ou um erro.',
      'notifications.automationFailed': 'Uma automação não conseguir enviar', 'notifications.automationFailed.hint': 'Um aviso só, até ela voltar a funcionar. Se era o aviso de uma gravação a quem participa, toda vez, também em pausa e, sem som, no horário de silêncio.',
      'notifications.quiet': 'Horário de silêncio', 'notifications.quiet.on': 'Não avisar em um horário', 'notifications.quiet.from': 'Das', 'notifications.quiet.hint': 'O que for sobre uma gravação em andamento chega mesmo assim, sem som.', 'notifications.paused.hint': 'O que for sobre uma gravação em andamento continua chegando.', 'notifications.quiet.to': 'Até',
      'notifications.test': 'Enviar um aviso de teste', 'notifications.test.sent': 'Aviso enviado. Se não apareceu, confira as notificações do sistema.', 'notifications.test.blocked': 'O sistema não permite avisos agora.',
    },
    en: {
      'notifications.page': 'Notifications', 'notifications.atLogin': 'Open Açaí when the computer starts', 'notifications.atLogin.off': 'Notifications only come while Açaí is open: after a restart, nothing is announced until you open it.', 'notifications.atLogin.on': 'Notifications only come while Açaí is open, and it opens when the computer starts.', 'notifications.paused': 'Notifications paused until {when}', 'notifications.resume': 'Resume notifications', 'notifications.what': 'Tell me when', 'notifications.meetingStart': 'A meeting is about to start', 'notifications.meetingStart.hint': 'Calendar meetings with a link or other people.', 'notifications.before': 'How early', 'notifications.atStart': 'At the start', 'notifications.minutes': '{n} {n|minute|minutes} before',
      'notifications.notesReady': 'Notes are ready', 'notifications.recordingStopped': 'A recording stops by itself', 'notifications.recordingStopped.hint': 'After silence (it asks at 10 quiet minutes and stops after 10 more without an answer; the time is set in Audio), at the end of a call, when the computer sleeps or recording fails.',
      'notifications.automationFailed': 'An automation cannot send', 'notifications.automationFailed.hint': 'A single notice, until it works again. If it was to tell the participants of a recording, each time, also while paused and, without a sound, in quiet hours.',
      'notifications.quiet': 'Quiet hours', 'notifications.quiet.on': 'Stay silent during certain hours', 'notifications.quiet.from': 'From', 'notifications.quiet.hint': 'What concerns a recording in progress still arrives, without a sound.', 'notifications.paused.hint': 'What concerns a recording in progress still arrives.', 'notifications.quiet.to': 'To',
      'notifications.test': 'Send a test notification', 'notifications.test.sent': 'Sent. If nothing appeared, check the system notification settings.', 'notifications.test.blocked': 'The system does not allow notifications right now.',
    },
  },
})
