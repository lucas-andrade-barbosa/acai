import { useEffect, useRef, useState } from 'react'
import { Keyboard, RotateCcw, X } from 'lucide-react'
import { fromEvent, otherKey, typedByAltGr } from '@shared/accelerator'
import { shortcutsContract, type SetResult, type ShortcutInfo } from '@shared/contracts/shortcuts'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { isMac, keyLabel } from '../../core/platform'
import { useQuery } from '../../core/query'
import { commands } from '../../core/registry'
import { go } from '../../core/router'
import { Button, IconButton, Row, Section, toast, toastError } from '../../ui'

const shortcuts = client(shortcutsContract)

/** The window's own shortcuts that are not commands. */
const BUILT_IN: [string, string][] = [
  ['Ctrl+S', 'shortcuts.sidebar'], ['Ctrl+[', 'shortcuts.back'], ['Ctrl+]', 'shortcuts.forward'], ['Ctrl+,', 'shortcuts.settings'],
  ['Ctrl+W', 'shortcuts.close'], ['Ctrl+=', 'shortcuts.zoomIn'], ['Ctrl+-', 'shortcuts.zoomOut'], ['Ctrl+0', 'shortcuts.zoomReset'],
]

const Keys = ({ keys }: { keys: string }) => <kbd className="rounded-md border border-line bg-fill px-1.5 py-0.5 font-sans text-[12px] whitespace-nowrap text-ink-2">{keyLabel(keys)}</kbd>

function Editable({ shortcut }: { shortcut: ShortcutInfo }) {
  const { t } = useT()
  const [capturing, setCapturing] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const name = t(shortcut.label)
  const keys = shortcut.keys ? keyLabel(shortcut.keys) : t('shortcuts.none')
  /** what each key types by itself on the keyboard in use */
  const layout = useRef<ReadonlyMap<string, string> | null>(null)
  useEffect(() => {
    if (!capturing) return
    const keyboard = (navigator as { keyboard?: { getLayoutMap(): Promise<ReadonlyMap<string, string>> } }).keyboard
    void keyboard?.getLayoutMap().then((map) => { layout.current = map }, () => {})
    void shortcuts.pause({ on: true })
    return () => { void shortcuts.pause({ on: false }) }
  }, [capturing])
  const report = (r: SetResult) => setProblem(r.ok ? null : t(`shortcuts.problem.${r.reason}`, { by: r.by ? t(r.by) : '' }))
  const save = (keys: string | null) => { setCapturing(false); shortcuts.set({ id: shortcut.id, keys }).then(report, toastError) }
  const hint = problem ?? (shortcut.state === 'taken' ? (shortcut.by ? t('shortcuts.usedBy', { by: t(shortcut.by) }) : t('shortcuts.taken')) : capturing ? t('shortcuts.pressing') : null)
  return (
    <Row label={name} {...(hint ? { hint } : {})}>
      {/* a label replaces what the button shows, so it has to say the keys too */}
      <Button size="sm" aria-label={t('shortcuts.change', { name, keys: capturing ? t('shortcuts.press') : keys })} onClick={() => { setProblem(null); setCapturing(true) }} onBlur={() => setCapturing(false)}
        onKeyDown={(e) => {
          if (!capturing || e.key === 'Tab') return
          e.preventDefault(); e.stopPropagation()
          if (e.key === 'Escape') return setCapturing(false)
          if (e.key === 'Backspace') return save(null)
          const own = layout.current?.get(e.code)
          // a Mac has no AltGr, and what Option types is refused with the rest when it is saved
          const typed = isMac() ? null : typedByAltGr(e.nativeEvent, own, layout.current ?? undefined)
          if (typed) {
            setCapturing(false)
            return setProblem(typed === 'Dead' ? t('shortcuts.problem.accent') : t('shortcuts.problem.types', { char: typed }))
          }
          if (otherKey(e.nativeEvent, own, isMac())) {
            setCapturing(false)
            return setProblem(t('shortcuts.problem.layout'))
          }
          const pressed = fromEvent(e.nativeEvent, isMac())
          if (pressed) save(pressed)
        }}>
        {capturing ? t('shortcuts.press') : keys}
      </Button>
      <IconButton icon={X} label={t('shortcuts.clear', { name })} disabled={!shortcut.keys} onClick={() => save(null)} />
      <IconButton icon={RotateCcw} label={t('shortcuts.reset', { name })} disabled={shortcut.keys === shortcut.defaultKeys} onClick={() => { setProblem(null); shortcuts.reset({ id: shortcut.id }).then(report, toastError) }} />
    </Row>
  )
}

/** A combination another program holds does nothing when pressed, so it is said once, without waiting to be looked for. */
function TakenNotice() {
  const { t } = useT()
  const told = useRef(false)
  useEffect(() => {
    void shortcuts.list().then((all) => {
      const taken = all.find((s) => s.state === 'taken')
      if (!taken || told.current) return
      told.current = true
      const name = t(taken.label)
      toast(taken.by ? t('shortcuts.usedNotice', { name, by: t(taken.by) }) : t('shortcuts.takenNotice', { name }), { ms: 12_000, action: { label: t('shortcuts.see'), run: () => go('/settings/shortcuts') } })
    }, () => {})
  }, [t])
  return null
}

function ShortcutSettings() {
  const { t } = useT()
  const q = useQuery('shortcuts', () => shortcuts.list())
  useEvent(shortcutsContract, 'changed', q.reload)
  const own = commands.filter((c) => c.shortcut).map((c): [string, string] => [c.shortcut!, c.label])
  const listed = [...own, ...BUILT_IN.filter(([keys]) => !own.some(([other]) => other === keys))]
  return (
    <>
      <Section title={t('shortcuts.global')} description={t(window.acai.wayland ? 'shortcuts.global.wayland' : 'shortcuts.global.hint')}>
        {q.data?.filter((s) => !s.local).map((s) => <Editable key={s.id} shortcut={s} />)}
      </Section>
      <Section title={t('shortcuts.window')}>
        {q.data?.filter((s) => s.local).map((s) => <Editable key={s.id} shortcut={s} />)}
        {listed.map(([keys, label]) => <Row key={keys} label={t(label)}><Keys keys={keys} /></Row>)}
      </Section>
    </>
  )
}

export default defineUi({
  id: 'shortcuts',
  slots: { overlay: { order: 50, component: TakenNotice } },
  settings: [{ id: 'shortcuts', label: 'shortcuts.page', icon: Keyboard, order: 8, group: 'app', component: ShortcutSettings, keywords: 'atalho shortcut teclado keyboard hotkey' }],
  strings: {
    'pt-BR': {
      'shortcuts.page': 'Atalhos', 'shortcuts.global': 'Em qualquer programa', 'shortcuts.global.hint': 'Clique e pressione a nova combinação. Backspace desliga, Esc cancela.', 'shortcuts.global.hint.onMac': 'Clique e pressione a nova combinação. Delete desliga, Esc cancela.', 'shortcuts.global.wayland': 'Clique e pressione a nova combinação. Backspace desliga, Esc cancela. Nesta sessão (Wayland), o sistema só entrega estes atalhos quando uma janela do Açaí está na frente. Em uma sessão X11 eles valem em qualquer programa.', 'shortcuts.window': 'Dentro do Açaí',
      'shortcuts.record': 'Iniciar ou parar a gravação', 'shortcuts.show': 'Abrir o Açaí', 'shortcuts.newNote': 'Nova nota',
      'shortcuts.change': 'Mudar o atalho: {name} ({keys})', 'shortcuts.takenNotice': 'O atalho “{name}” não funciona: outro programa já usa a combinação.', 'shortcuts.takenNotice.onMac': 'O atalho “{name}” não funciona: o macOS ou outro programa já usa a combinação.', 'shortcuts.see': 'Ver atalhos', 'shortcuts.clear': 'Desligar o atalho: {name}', 'shortcuts.reset': 'Voltar ao padrão: {name}', 'shortcuts.press': 'Pressione as teclas', 'shortcuts.pressing': 'Use Ctrl, Alt ou a tecla Windows junto com outra tecla.', 'shortcuts.pressing.onMac': 'Use Cmd, Option ou Control junto com outra tecla.', 'shortcuts.none': 'Sem atalho',
      'shortcuts.taken': 'Outro programa já usa esta combinação. Escolha outra.', 'shortcuts.taken.onMac': 'O macOS ou outro programa já usa esta combinação. Escolha outra.', 'shortcuts.usedBy': 'O Açaí já usa esta combinação em “{by}”. Escolha outra.', 'shortcuts.usedNotice': 'O atalho “{name}” não funciona: a combinação já é de “{by}”.', 'shortcuts.problem.taken': 'Outro programa já usa essa combinação, então o atalho não mudou.', 'shortcuts.problem.altcode': 'Alt com o teclado numérico é como se digitam símbolos no Windows. Escolha outra.', 'shortcuts.problem.altcode.onMac': 'No Mac, Option com essa tecla digita um símbolo. Junte Cmd ou Control, ou escolha outra.', 'shortcuts.problem.used': 'Já usada em “{by}”.', 'shortcuts.problem.reserved': 'Esta combinação é usada por quase todos os programas.', 'shortcuts.problem.reserved.onMac': 'Esta combinação é usada pelo macOS ou por quase todos os programas.', 'shortcuts.problem.invalid': 'Junte Ctrl, Alt ou a tecla Windows a uma tecla.', 'shortcuts.problem.invalid.onMac': 'Junte Cmd, Option ou Control a uma tecla.', 'shortcuts.problem.types': 'Neste teclado essa combinação digita “{char}”. Escolha outra.', 'shortcuts.problem.accent': 'Neste teclado essa combinação digita um acento. Escolha outra.', 'shortcuts.problem.layout': 'Essa tecla não pode ser usada em atalhos neste teclado. Escolha uma letra, um número ou uma tecla de função.',
      'shortcuts.sidebar': 'Mostrar ou esconder a barra lateral', 'shortcuts.back': 'Voltar', 'shortcuts.forward': 'Avançar', 'shortcuts.settings': 'Configurações', 'shortcuts.close': 'Fechar a janela', 'shortcuts.zoomIn': 'Aumentar zoom', 'shortcuts.zoomOut': 'Diminuir zoom', 'shortcuts.zoomReset': 'Tamanho original',
    },
    en: {
      'shortcuts.page': 'Shortcuts', 'shortcuts.global': 'In any program', 'shortcuts.global.hint': 'Click and press the new combination. Backspace switches it off, Esc cancels.', 'shortcuts.global.hint.onMac': 'Click and press the new combination. Delete switches it off, Esc cancels.', 'shortcuts.global.wayland': 'Click and press the new combination. Backspace switches it off, Esc cancels. In this session (Wayland), the system only hands over these shortcuts while an Açaí window is in front. In an X11 session they work in any program.', 'shortcuts.window': 'Inside Açaí',
      'shortcuts.record': 'Start or stop recording', 'shortcuts.show': 'Open Açaí', 'shortcuts.newNote': 'New note',
      'shortcuts.change': 'Change shortcut: {name} ({keys})', 'shortcuts.takenNotice': 'The “{name}” shortcut does not work: another program already uses the combination.', 'shortcuts.takenNotice.onMac': 'The “{name}” shortcut does not work: macOS or another program already uses the combination.', 'shortcuts.see': 'See shortcuts', 'shortcuts.clear': 'Switch off shortcut: {name}', 'shortcuts.reset': 'Back to default: {name}', 'shortcuts.press': 'Press the keys', 'shortcuts.pressing': 'Use Ctrl, Alt or the Windows key together with another key.', 'shortcuts.pressing.onMac': 'Use Cmd, Option or Control together with another key.', 'shortcuts.none': 'No shortcut',
      'shortcuts.taken': 'Another program already uses this combination. Choose another one.', 'shortcuts.taken.onMac': 'macOS or another program already uses this combination. Choose another one.', 'shortcuts.usedBy': 'Açaí already uses this combination for “{by}”. Choose another one.', 'shortcuts.usedNotice': 'The “{name}” shortcut does not work: the combination already belongs to “{by}”.', 'shortcuts.problem.taken': 'Another program already uses that combination, so the shortcut was not changed.', 'shortcuts.problem.altcode': 'Alt with the number pad is how symbols are typed in Windows. Choose another one.', 'shortcuts.problem.altcode.onMac': 'On a Mac, Option with that key types a symbol. Add Cmd or Control, or choose another one.', 'shortcuts.problem.used': 'Already used by “{by}”.', 'shortcuts.problem.reserved': 'Almost every program uses this combination.', 'shortcuts.problem.reserved.onMac': 'macOS or almost every program uses this combination.', 'shortcuts.problem.invalid': 'Put Ctrl, Alt or the Windows key together with a key.', 'shortcuts.problem.invalid.onMac': 'Put Cmd, Option or Control together with a key.', 'shortcuts.problem.types': 'On this keyboard that combination types “{char}”. Choose another one.', 'shortcuts.problem.accent': 'On this keyboard that combination types an accent. Choose another one.', 'shortcuts.problem.layout': 'That key cannot be used in shortcuts on this keyboard. Choose a letter, a number or a function key.',
      'shortcuts.sidebar': 'Show or hide the sidebar', 'shortcuts.back': 'Back', 'shortcuts.forward': 'Forward', 'shortcuts.settings': 'Settings', 'shortcuts.close': 'Close window', 'shortcuts.zoomIn': 'Zoom in', 'shortcuts.zoomOut': 'Zoom out', 'shortcuts.zoomReset': 'Actual size',
    },
  },
})
