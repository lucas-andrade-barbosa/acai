import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { PhoneCall } from 'lucide-react'
import { BROWSERS, callsContract, type CallCardView, type CardButton } from '@shared/contracts/calls'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { Button } from '../../ui'

const calls = client(callsContract)
/** the line around it, above and below */
const EDGE = 2
// what goes wrong is said by the app's own window
const press = (button: CardButton) => () => { calls.cardPressed({ button }).catch(() => undefined) }

function Quiet({ button, children }: { button: CardButton; children: string }) {
  return <button type="button" onClick={press(button)} className="rounded-sm text-left text-[12px]/5 text-ink-2 underline-offset-2 hover:text-ink hover:underline">{children}</button>
}

/** The solid sheet, on a window that is transparent, so that its edge is round. */
function Sheet({ box, children }: { box: Ref<HTMLDivElement>; children: ReactNode }) {
  const { t } = useT()
  return <aside aria-label={t('calls.card.label')} className="h-full overflow-hidden rounded-2xl border border-line-strong bg-bg"><div ref={box} className="p-4">{children}</div></aside>
}

/** The whole of the small window that asks about a call, over the other programs. */
function Card() {
  const { t } = useT()
  const [view, setView] = useState<CallCardView | null>(null)
  const heard = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  useEvent(callsContract, 'card', (now) => { heard.current = true; if (now) setView(now) })
  useLayoutEffect(() => { document.body.style.background = 'transparent' }, [])
  useEffect(() => { calls.card().then((now) => { if (!heard.current) setView(now) }, () => undefined) }, [])
  // the window is as tall as what it says, and is shown once that is drawn
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    let told = 0
    const tell = () => { const height = Math.ceil(el.getBoundingClientRect().height); if (el.offsetHeight && height !== told) { told = height; calls.cardFits({ height: height + EDGE }).catch(() => undefined) } }
    let stop = false, watch: ResizeObserver | undefined
    // in its own letters, so that it does not change under the person's eyes
    void document.fonts.ready.then(() => { if (stop) return; tell(); watch = new ResizeObserver(tell); watch.observe(el) })
    return () => { stop = true; watch?.disconnect() }
  }, [view])
  if (!view) return null
  const { app } = view
  if (view.kind === 'silenced') return (
    <Sheet box={box}>
      <p role="status" className="text-[13px]">{t('calls.card.silenced', { app })}</p>
      <div className="mt-3 grid grid-cols-2 gap-2"><Button onClick={press('undo')}>{t('common.undo')}</Button><Button onClick={press('close')}>{t('common.close')}</Button></div>
    </Sheet>
  )
  const { meeting } = view, browser = BROWSERS.includes(app)
  return (
    <Sheet box={box}>
      <div className="flex items-start gap-2.5">
        <PhoneCall size={17} className="mt-0.5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[14px]/5 font-semibold">{meeting ? t('calls.card.title', { app: meeting.service }) : browser ? t('calls.card.browser') : t('calls.card.title', { app })}</p>
          {meeting?.title && <p className="mt-0.5 line-clamp-2 text-[13px] break-words">{meeting.title}</p>}
          <p className="mt-1 text-[12px]/4.5 text-ink-2">{!meeting && browser && `${t('calls.card.browser.body', { app })} `}{t(view.setup ? 'calls.card.setup' : 'calls.card.body')}</p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2"><Button onClick={press('no')}>{t('calls.card.no')}</Button><Button variant="primary" onClick={press('yes')}>{t('calls.card.yes')}</Button></div>
      <div className="mt-2.5 flex flex-wrap items-start justify-between gap-x-3">
        {view.copies && !view.setup && <Quiet button="copy">{t('calls.card.copy')}</Quiet>}
        <Quiet button="never">{t('calls.card.never', { app })}</Quiet>
        <Quiet button="settings">{t('calls.card.settings')}</Quiet>
      </div>
    </Sheet>
  )
}

export default defineUi({
  id: 'calls',
  routes: [{ path: '/call-card', component: Card, bare: true }],
  strings: {
    'pt-BR': {
      'calls.card.label': 'Pergunta sobre a chamada', 'calls.card.title': 'Você está em uma chamada no {app}?', 'calls.card.browser': 'Você está em uma chamada no navegador?', 'calls.card.browser.body': 'O {app} está usando o microfone.',
      'calls.card.body': 'Quer que o Açaí anote? Avise as outras pessoas.', 'calls.card.setup': 'Quer que o Açaí anote? A gravação ainda está desligada: “Gravar” mostra como ligar.',
      'calls.card.yes': 'Gravar', 'calls.card.no': 'Agora não', 'calls.card.copy': 'Gravar e copiar o aviso', 'calls.card.never': 'Não perguntar mais para o {app}', 'calls.card.settings': 'Configurações',
      'calls.card.silenced': 'Certo. O Açaí não pergunta mais sobre chamadas no {app}. Para voltar atrás depois, abra Configurações > Áudio.',
      'calls.setup.title': 'Ligar a gravação', 'calls.setup.body': 'Para anotar a chamada, o Açaí ouve o seu microfone e o som do computador. Ninguém entra na chamada.',
      'calls.setup.words': 'Falta também escolher quem transforma a fala em texto. A próxima tela mostra como. Quando estiver pronto, clique em “Gravar” no aviso do canto.',
      'calls.setup.testing': 'Isto ainda está em teste: em um computador, o som do Windows parou por um ou dois minutos. Se acontecer com você, desligue em Configurações > Áudio.', 'calls.setup.testing.onMac': 'Você pode desligar quando quiser em Configurações > Áudio.',
      'calls.setup.yes': 'Ligar e gravar', 'calls.setup.next': 'Ligar e continuar', 'calls.setup.done': 'A gravação está ligada. Essa chamada já acabou.',
    },
    en: {
      'calls.card.label': 'Question about the call', 'calls.card.title': 'Are you on a call in {app}?', 'calls.card.browser': 'Are you on a call in the browser?', 'calls.card.browser.body': '{app} is using the microphone.',
      'calls.card.body': 'Should Açaí take notes? Let the others know.', 'calls.card.setup': 'Should Açaí take notes? Recording is still turned off: “Record” shows how to turn it on.',
      'calls.card.yes': 'Record', 'calls.card.no': 'Not now', 'calls.card.copy': 'Record and copy the notice', 'calls.card.never': 'Don’t ask again about {app}', 'calls.card.settings': 'Settings',
      'calls.card.silenced': 'Fine. Açaí no longer asks about calls in {app}. To undo this later, open Settings > Audio.',
      'calls.setup.title': 'Turn recording on', 'calls.setup.body': 'To take notes of the call, Açaí listens to your microphone and to the computer. Nobody joins the call.',
      'calls.setup.words': 'You also have to choose who turns speech into text. The next screen shows how. When it is ready, click “Record” in the notice in the corner.',
      'calls.setup.testing': 'This is still being tested: on one computer, Windows sound stopped for a minute or two. If it happens to you, turn this off in Settings > Audio.', 'calls.setup.testing.onMac': 'You can turn this off at any time in Settings > Audio.',
      'calls.setup.yes': 'Turn on and record', 'calls.setup.next': 'Turn on and continue', 'calls.setup.done': 'Recording is on. That call is already over.',
    },
  },
})
