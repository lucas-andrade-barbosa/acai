import { AppWindow, LogOut } from 'lucide-react'
import { desktopContract } from '@shared/contracts/desktop'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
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
  const tray = useQuery('desktop.tray', () => desktop.tray())
  useEvent(desktopContract, 'trayChanged', tray.reload)
  const noTray = tray.data?.shown === false
  return (
    <>
      <Section title={t('desktop.window')}>
        {noTray ? <Row label={t('desktop.noTray')} hint={t('desktop.noTray.hint')} />
          : <Toggle name="desktop.closeToTray" label="desktop.closeToTray" hint="desktop.closeToTray.hint" />}
      </Section>
      <Section title={t('desktop.startup')} description={t('desktop.startup.hint')}>
        <Toggle name="desktop.openAtLogin" label="desktop.openAtLogin" />
        {atLogin && <Toggle name="desktop.startHidden" label={noTray ? 'desktop.startMinimised' : 'desktop.startHidden'} hint="desktop.startHidden.hint" />}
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
      'desktop.page': 'Sistema', 'desktop.window': 'Janela', 'desktop.closeToTray': 'Continuar na bandeja ao fechar a janela', 'desktop.closeToTray.onMac': 'Continuar na barra de menus ao fechar a janela', 'desktop.closeToTray.hint': 'Os avisos de reunião continuam chegando. Para sair de verdade, use o ícone na bandeja ou {keys:Ctrl+Q}.', 'desktop.closeToTray.hint.onMac': 'Ele continua no Dock e na barra de menus, e os avisos de reunião continuam chegando. Para sair de verdade, use o ícone na barra de menus ou {keys:Ctrl+Q}.',
      'desktop.noTray': 'Fechar a janela encerra o Açaí', 'desktop.noTray.hint': 'Este sistema não mostra ícones na bandeja. Para continuar recebendo os avisos de reunião, minimize a janela.', 'desktop.startMinimised': 'Começar com a janela minimizada',
      'desktop.startup': 'Ao ligar o computador', 'desktop.startup.hint': 'Vale para o aplicativo instalado.', 'desktop.startup.hint.onMac': 'Vale para o aplicativo instalado. O macOS pode pedir que você permita em Ajustes do Sistema, Geral, Itens de Início.', 'desktop.openAtLogin': 'Abrir o Açaí junto com o sistema', 'desktop.startHidden': 'Começar escondido na bandeja', 'desktop.startHidden.onMac': 'Começar sem abrir a janela', 'desktop.startHidden.hint': 'Só quando for aberto junto com o sistema.', 'desktop.startHidden.hint.onMac': 'Só quando for aberto junto com o sistema. O Açaí fica no Dock e na barra de menus.', 'desktop.quit': 'Sair do Açaí',
    },
    en: {
      'desktop.page': 'System', 'desktop.window': 'Window', 'desktop.closeToTray': 'Keep running in the tray when the window is closed', 'desktop.closeToTray.onMac': 'Keep running in the menu bar when the window is closed', 'desktop.closeToTray.hint': 'Meeting reminders keep arriving. To really quit, use the tray icon or {keys:Ctrl+Q}.', 'desktop.closeToTray.hint.onMac': 'It stays in the Dock and the menu bar, and meeting reminders keep arriving. To really quit, use the menu bar icon or {keys:Ctrl+Q}.',
      'desktop.noTray': 'Closing the window quits Açaí', 'desktop.noTray.hint': 'This system shows no tray icons. To keep getting meeting reminders, minimise the window.', 'desktop.startMinimised': 'Start with the window minimised',
      'desktop.startup': 'When the computer starts', 'desktop.startup.hint': 'Applies to the installed app.', 'desktop.startup.hint.onMac': 'Applies to the installed app. macOS may ask you to allow it in System Settings, General, Login Items.', 'desktop.openAtLogin': 'Open Açaí when the system starts', 'desktop.startHidden': 'Start hidden in the tray', 'desktop.startHidden.onMac': 'Start without opening the window', 'desktop.startHidden.hint': 'Only when it is opened by the system.', 'desktop.startHidden.hint.onMac': 'Only when it is opened by the system. Açaí stays in the Dock and the menu bar.', 'desktop.quit': 'Quit Açaí',
    },
  },
})
