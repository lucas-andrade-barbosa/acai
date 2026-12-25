import { AppWindow, LogOut } from 'lucide-react'
import { desktopContract } from '@shared/contracts/desktop'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useSetting } from '../../core/settings'
import { Button, Row, Section, Switch, toastError } from '../../ui'

const desktop = client(desktopContract)
const quit = () => void desktop.quit().catch(toastError)

function Toggle({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const { t } = useT()
  const [value, set] = useSetting<boolean>(name)
  return <Row label={t(label)} {...(hint ? { hint: t(hint) } : {})}><Switch label={t(label)} checked={!!value} onChange={set} /></Row>
}

function System() {
  const { t } = useT()
  const [atLogin] = useSetting<boolean>('desktop.openAtLogin')
  return (
    <>
      <Section title={t('desktop.window')}>
        <Toggle name="desktop.closeToTray" label="desktop.closeToTray" hint="desktop.closeToTray.hint" />
      </Section>
      <Section title={t('desktop.startup')} description={t('desktop.startup.hint')}>
        <Toggle name="desktop.openAtLogin" label="desktop.openAtLogin" />
        {atLogin && <Toggle name="desktop.startHidden" label="desktop.startHidden" hint="desktop.startHidden.hint" />}
      </Section>
      <Button icon={LogOut} onClick={quit}>{t('desktop.quit')}</Button>
    </>
  )
}

export default defineUi({
  id: 'desktop',
  settings: [{ id: 'system', label: 'desktop.page', icon: AppWindow, order: 5, group: 'app', component: System, keywords: 'bandeja tray iniciar startup inicialização' }],
  commands: [{ id: 'desktop.quit', label: 'desktop.quit', icon: LogOut, shortcut: 'Ctrl+Q', always: true, run: quit }],
  strings: {
    'pt-BR': {
      'desktop.page': 'Sistema', 'desktop.window': 'Janela', 'desktop.closeToTray': 'Continuar na bandeja ao fechar a janela', 'desktop.closeToTray.hint': 'Os avisos de reunião continuam chegando. Para sair de verdade, use o ícone na bandeja ou Ctrl+Q.',
      'desktop.startup': 'Ao ligar o computador', 'desktop.startup.hint': 'Vale para o aplicativo instalado.', 'desktop.openAtLogin': 'Abrir o Açaí junto com o sistema', 'desktop.startHidden': 'Começar escondido na bandeja', 'desktop.startHidden.hint': 'Só quando for aberto junto com o sistema.', 'desktop.quit': 'Sair do Açaí',
    },
    en: {
      'desktop.page': 'System', 'desktop.window': 'Window', 'desktop.closeToTray': 'Keep running in the tray when the window is closed', 'desktop.closeToTray.hint': 'Meeting reminders keep arriving. To really quit, use the tray icon or Ctrl+Q.',
      'desktop.startup': 'When the computer starts', 'desktop.startup.hint': 'Applies to the installed app.', 'desktop.openAtLogin': 'Open Açaí when the system starts', 'desktop.startHidden': 'Start hidden in the tray', 'desktop.startHidden.hint': 'Only when it is opened by the system.', 'desktop.quit': 'Quit Açaí',
    },
  },
})
