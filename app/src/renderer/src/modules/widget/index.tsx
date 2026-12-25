import { useRef, type PointerEvent } from 'react'
import { GripVertical, Minimize2, Minus, Pause, PictureInPicture2 } from 'lucide-react'
import type { WidgetLook, WidgetView } from '@shared/contracts/widget'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useSetting } from '../../core/settings'
import { Button, cx, IconButton, Row, Section, Select, Switch, toastError } from '../../ui'
import berry from './berry.svg'
import { Panel } from './panel'
import { Controls, Meter, QuickNote, Time } from './parts'
import { quiet, useWidget, widget, type Levels } from './use-widget'

/** Açaí's own icon, which `scripts/make-icons.mjs` writes. */
const Berry = ({ faded }: { faded: boolean }) => <img src={berry} width="26" height="26" alt="" draggable={false} className={cx('transition-opacity', faded && 'opacity-50')} />

/** Açaí's icon with the sound under it. The pointer on it opens the panel, a click keeps it open, and it can be dragged anywhere. */
function Small({ view, levels }: { view: WidgetView; levels: Levels }) {
  const { t } = useT()
  const from = useRef<{ x: number; y: number; dx: number; dy: number; moved: boolean } | null>(null)
  const paused = view.state === 'paused', pinned = view.panel === 'pinned'
  const drag = (e: PointerEvent, done: boolean) => {
    const start = from.current
    if (!start) return
    const dx = Math.round(e.screenX - start.x), dy = Math.round(e.screenY - start.y)
    // a hand is never quite still while it clicks
    if (!start.moved && Math.hypot(dx, dy) < 4) return
    Object.assign(start, { dx, dy, moved: true })
    void widget.drag({ dx, dy, done })
  }
  // the event itself has no place in it: the icon stays where it was last
  const cancel = () => {
    const start = from.current
    from.current = null
    if (start?.moved) void widget.drag({ dx: start.dx, dy: start.dy, done: true })
  }
  const what = `${t(view.preview ? 'widget.preview' : paused ? 'widget.paused' : 'widget.recording')}. ${t('widget.expand')}`
  return (
    <button type="button" aria-label={what} aria-expanded={view.panel !== 'closed'}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch' && !e.buttons) void widget.hover({ on: true }) }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        from.current = { x: e.screenX, y: e.screenY, dx: 0, dy: 0, moved: false }
        void widget.hover({ on: false })
      }}
      onPointerMove={(e) => drag(e, false)} onPointerUp={(e) => drag(e, true)} onPointerCancel={cancel}
      onClick={() => { const moved = from.current?.moved; from.current = null; if (!moved) void widget.panel({ to: pinned ? 'closed' : 'pinned' }) }}
      // the window behind is transparent: what changes with the pointer goes over the solid colour, never in its place
      className="flex h-full w-full touch-none flex-col items-center justify-center gap-1.5 rounded-2xl border border-line-strong bg-elevated hover:bg-linear-to-b hover:from-fill hover:to-fill active:from-fill-hover active:to-fill-hover">
      <Berry faded={paused} />
      {paused ? <Pause size={16} className="text-ink-2" aria-hidden /> : <Meter levels={levels} label={t('widget.level')} />}
    </button>
  )
}

function Bar() {
  const { t } = useT()
  const w = useWidget()
  const { view, levels, error, saved, writing } = w
  if (!view) return null
  if (view.look === 'icon') return <Small view={view} levels={levels} />
  const paused = view.state === 'paused'
  return (
    <div onKeyDown={(e) => { if (e.key === 'Escape' && writing) w.write(false) }} className="relative flex h-full flex-col justify-center overflow-hidden rounded-2xl border border-line-strong bg-elevated">
      {error && <p role="alert" className="absolute inset-0 z-10 flex items-center justify-center bg-elevated px-4 text-center text-[12px] leading-tight text-rec">{error}</p>}
      <div role="toolbar" aria-label={t('widget.bar')} className="drag flex h-13 shrink-0 items-center gap-1.5 pr-2 pl-1">
        <GripVertical size={14} className="shrink-0 text-ink-3" aria-hidden />
        <Time view={view} levels={levels} />
        <Meter levels={paused ? quiet : levels} label={t('widget.level')} />
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2">{saved ? t('widget.noted') : view.preview ? t('widget.preview') : view.title || (paused ? t('widget.paused') : t('widget.recording'))}</span>
        <Controls w={w} view={view} />
        <IconButton icon={Minimize2} label={t('widget.shrink')} onClick={w.run(() => widget.look({ look: 'icon' }))} />
        <IconButton icon={Minus} label={t('widget.hide')} onClick={w.run(widget.dismiss)} />
      </div>
      {writing && <QuickNote w={w} />}
    </div>
  )
}

function Toggle({ name, label, hint }: { name: string; label: string; hint?: string }) {
  const { t } = useT()
  const [value, set] = useSetting<boolean>(name)
  return <Row label={t(label)} {...(hint ? { hint: t(hint) } : {})}><Switch label={t(label)} checked={!!value} onChange={set} /></Row>
}

function WidgetSettings() {
  const { t } = useT()
  const [look, setLook] = useSetting<WidgetLook>('widget.look')
  return (
    <Section title={t('widget.page')} description={t('widget.about')}>
      <Toggle name="widget.enabled" label="widget.enabled" />
      <Row label={t('widget.size')} hint={t(`widget.size.${look ?? 'icon'}.hint`)}><Select label={t('widget.size')} value={look ?? 'icon'} onChange={setLook} options={[{ value: 'icon', label: t('widget.size.icon') }, { value: 'bar', label: t('widget.size.bar') }]} /></Row>
      {window.acai.platform === 'linux'
        ? <Row label={t('widget.hideFromSharing')} hint={t('widget.hideFromSharing.hint')} />
        : <Toggle name="widget.hideFromSharing" label="widget.hideFromSharing" hint="widget.hideFromSharing.hint" />}
      <Row label={t('widget.try')} hint={t(look === 'bar' ? 'widget.try.hint' : 'widget.try.icon')}><Button size="sm" onClick={() => void widget.preview().catch(toastError)}>{t('widget.show')}</Button></Row>
    </Section>
  )
}

export default defineUi({
  id: 'widget',
  routes: [{ path: '/widget', component: Bar, bare: true }, { path: '/widget-panel', component: Panel, bare: true }],
  settings: [{ id: 'widget', label: 'widget.page', icon: PictureInPicture2, order: 6, group: 'app', component: WidgetSettings, keywords: 'barra ícone transcrição ao vivo bar icon live transcript' }],
  strings: {
    'pt-BR': {
      'widget.page': 'Ícone de gravação', 'widget.about': 'Fica sobre as outras janelas enquanto você grava. Passe o mouse nele para ver a transcrição ao vivo e os controles.', 'widget.enabled': 'Mostrar durante a gravação', 'widget.hideFromSharing': 'Esconder ao compartilhar a tela', 'widget.hideFromSharing.hint': 'O ícone, a transcrição e a barra não aparecem em capturas nem no compartilhamento de tela.',
      'widget.try': 'Escolher o lugar', 'widget.try.hint': 'Arraste a barra pelo lado esquerdo; o lugar fica guardado.', 'widget.show': 'Mostrar agora',
      'widget.bar': 'Barra de gravação', 'widget.panel': 'Transcrição ao vivo', 'widget.transcript': 'O que está sendo dito', 'widget.controls': 'Controles da gravação', 'widget.level': 'Volume do áudio', 'widget.recording': 'Gravando', 'widget.paused': 'Em pausa', 'widget.preview': 'Exemplo', 'widget.noted': 'Anotado',
      'widget.listening': 'Ouvindo', 'widget.latest': 'Ir para o mais recente', 'widget.paused.why': 'Em pausa: nada está sendo gravado nem transcrito.', 'widget.locked': 'O Açaí está bloqueado. Desbloqueie para ver a transcrição.', 'widget.preview.why': 'Quando você gravar, o que for dito aparece aqui.',
      'widget.pause': 'Pausar', 'widget.resume': 'Retomar', 'widget.stop': 'Parar gravação', 'widget.note': 'Anotação rápida', 'widget.note.placeholder': 'Anote e tecle Enter', 'widget.open': 'Abrir a nota', 'widget.hide': 'Esconder até a próxima gravação', 'widget.shrink': 'Reduzir ao ícone', 'widget.keep': 'Manter aberto', 'widget.expand': 'Transcrição e controles',
      'widget.size': 'Formato', 'widget.size.bar': 'Barra completa', 'widget.size.icon': 'Ícone', 'widget.size.bar.hint': 'Tempo, som e botões sempre à vista, sem a transcrição.', 'widget.size.icon.hint': 'A transcrição e os controles abrem ao lado do ícone quando o mouse passa por ele. Um clique mantém tudo aberto; outro fecha.', 'widget.try.icon': 'Arraste o ícone para onde quiser; o lugar fica guardado.', 'widget.shortcut': 'Anotação rápida durante a gravação', 'widget.failed': 'Não deu certo. Tente pela janela do Açaí.',
      'error.no_recording': 'A gravação não está disponível.', 'error.not_recording': 'Nada está sendo gravado.',
    },
    en: {
      'widget.page': 'Recording icon', 'widget.about': 'It stays above other windows while you record. Rest the mouse on it to see the live transcript and the controls.', 'widget.enabled': 'Show while recording', 'widget.hideFromSharing': 'Hide from screen sharing', 'widget.hideFromSharing.hint': 'The icon, the transcript and the bar are left out of screenshots and screen sharing.',
      'widget.try': 'Choose the place', 'widget.try.hint': 'Drag the bar by its left side; the place is remembered.', 'widget.show': 'Show now',
      'widget.bar': 'Recording bar', 'widget.panel': 'Live transcript', 'widget.transcript': 'What is being said', 'widget.controls': 'Recording controls', 'widget.level': 'Audio level', 'widget.recording': 'Recording', 'widget.paused': 'Paused', 'widget.preview': 'Sample', 'widget.noted': 'Noted',
      'widget.listening': 'Listening', 'widget.latest': 'Go to the latest', 'widget.paused.why': 'Paused: nothing is being recorded or transcribed.', 'widget.locked': 'Açaí is locked. Unlock it to see the transcript.', 'widget.preview.why': 'When you record, what is said appears here.',
      'widget.pause': 'Pause', 'widget.resume': 'Resume', 'widget.stop': 'Stop recording', 'widget.note': 'Quick note', 'widget.note.placeholder': 'Write and press Enter', 'widget.open': 'Open the note', 'widget.hide': 'Hide until the next recording', 'widget.shrink': 'Shrink to the icon', 'widget.keep': 'Keep open', 'widget.expand': 'Transcript and controls',
      'widget.size': 'Shape', 'widget.size.bar': 'Whole bar', 'widget.size.icon': 'Icon', 'widget.size.bar.hint': 'Time, sound and buttons always in sight, without the transcript.', 'widget.size.icon.hint': 'The transcript and the controls open beside the icon when the mouse rests on it. A click keeps them open; another closes them.', 'widget.try.icon': 'Drag the icon wherever you like; the place is remembered.', 'widget.shortcut': 'Quick note while recording', 'widget.failed': 'That did not work. Try from the Açaí window.',
      'error.no_recording': 'Recording is not available.', 'error.not_recording': 'Nothing is being recorded.',
    },
  },
})
