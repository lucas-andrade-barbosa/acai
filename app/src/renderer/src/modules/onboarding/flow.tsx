import { useEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { FileText, Minus, X } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { onboardingContract } from '@shared/contracts/onboarding'
import { PROFILE_MAX } from '@shared/contracts/profile'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { isMac } from '../../core/platform'
import { settingsPages } from '../../core/registry'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { windowAction } from '../../core/window'
import { Boundary, Button, cx, Input, Select, toastError } from '../../ui'
import { AutoUpdate } from '../about/updates'
import { CalendarStart } from '../calendar/connect'
import { useLockState } from '../privacy/shared'
import { SpeechStart } from '../transcribe/settings'

export const onboarding = client(onboardingContract)

function Language() {
  const { t } = useT()
  const [language, setLanguage] = useSetting<'system' | 'pt-BR' | 'en'>('app.language')
  const [name, setName] = useSetting<string>('profile.name')
  return (
    <div className="flex flex-col items-center gap-3">
      <Select label={t('onboarding.language')} value={language} onChange={setLanguage} className="min-w-56" options={[{ value: 'system', label: t('onboarding.language.system') }, { value: 'pt-BR', label: 'Português (Brasil)' }, { value: 'en', label: 'English' }]} />
      {/* the one thing asked about the person, and it may be left blank */}
      <Input aria-label={t('onboarding.name')} placeholder={t('onboarding.name')} value={name ?? ''} maxLength={PROFILE_MAX.name} className="max-w-56" onChange={(e) => setName(e.target.value)} />
    </div>
  )
}

/** Shows another feature's own settings inside the step, so nothing is set up twice. */
function Connect({ page }: { page: string }) {
  const { t } = useT()
  const found = settingsPages.find((p) => p.id === page)
  if (!found) return <p className="rounded-xl border border-line bg-raised p-4 text-[13px] text-ink-2">{t('onboarding.later')}</p>
  return <div className="text-left"><Boundary key={found.id}><found.component /></Boundary></div>
}

function Sample({ done }: { done: (path: string) => void }) {
  const { t } = useT()
  return (
    <>
      <div className="flex justify-center"><Button icon={FileText} onClick={() => void onboarding.sample().then(({ noteId }) => done(`/note/${noteId}`), toastError)}>{t('onboarding.sample.open')}</Button></div>
      {/* it comes turned on, so it is said here, before the first time anything is asked */}
      <div className="mt-10 rounded-xl border border-line bg-raised text-left"><AutoUpdate /></div>
    </>
  )
}

const STEPS = ['language', 'audio', 'calendar', 'ai', 'sample'] as const

function Steps({ close }: { close: (path?: string) => void }) {
  const { t } = useT()
  const [saved, setStep] = useSetting<number>('onboarding.step')
  const index = Math.min(saved ?? 0, STEPS.length - 1)
  const step = STEPS[index]!
  const next = () => (index === STEPS.length - 1 ? close() : setStep(index + 1))
  return (
    <>
      {/* stays from step to step, so a screen reader says where "Continue" and "Back" led */}
      <p role="status" className="sr-only">{`${t('onboarding.progress', { at: index + 1, of: STEPS.length })}: ${t(`onboarding.${step}.title`)}`}</p>
      <div className="min-h-0 flex-1 overflow-y-auto px-6">
        <div className="mx-auto w-full max-w-[560px] pt-6 pb-10 text-center">
          <p className="text-[12px] text-ink-3">{t('onboarding.progress', { at: index + 1, of: STEPS.length })}</p>
          <Dialog.Title className="mt-2 font-serif text-[27px]/9 font-medium">{t(`onboarding.${step}.title`)}</Dialog.Title>
          <Dialog.Description className="mt-2 mb-6 text-[13px] text-ink-2">{t(`onboarding.${step}.body`)}</Dialog.Description>
          {step === 'language' && <Language />}
          {/* the recording feature owns the devices: its page has the switch, the choice and the test */}
          {step === 'calendar' && <div className="text-left"><Boundary key="calendar"><CalendarStart /></Boundary></div>}
          {step === 'audio' && <div className="text-left"><Boundary key="speech"><SpeechStart /></Boundary></div>}
          {(step === 'audio' || step === 'ai') && <Connect key={step} page={step} />}
          {step === 'sample' && <Sample done={close} />}
        </div>
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-6 py-3">
        <Button variant="ghost" onClick={() => close()}>{t('onboarding.skipAll')}</Button>
        <div className="flex gap-2">
          {index > 0 && <Button variant="ghost" onClick={() => setStep(index - 1)}>{t('nav.back')}</Button>}
          <Button variant="primary" onClick={next}>{t(index === STEPS.length - 1 ? 'onboarding.start' : 'onboarding.next')}</Button>
        </div>
      </footer>
    </>
  )
}

/** Always mounted; covers the window on a first run. */
export function Onboarding() {
  const { t } = useT()
  const [show, setShow] = useState(false)
  // a link the app was started with arrives before the answer about the first run, which must not cover it again
  const elsewhere = useRef(false)
  useEffect(() => { void onboarding.state().then((s) => setShow(s.show && !elsewhere.current)) }, [])
  useEvent(onboardingContract, 'changed', (s) => setShow(s.show))
  // asked for from outside (tray, notification, link): step aside for this run, and come back at the next start
  useEvent(appContract, 'navigate', () => { elsewhere.current = true; setShow(false) })
  // opened after the lock screen, the dialog would hide that screen from screen readers
  const locked = useLockState()?.locked ?? true
  const close = (path?: string) => { setShow(false); void onboarding.finish().then(() => { if (path) go(path) }, toastError) }
  return (
    <Dialog.Root open={show && !locked} onOpenChange={() => { /* it closes only by its own buttons */ }}>
      <Dialog.Portal>
        <Dialog.Popup className="fixed inset-0 z-40 flex flex-col bg-bg pb-[var(--toasts,0px)] text-ink outline-none">
          <div className="drag title-bar shrink-0" />
          <Steps close={close} />
          {/* last in the page, so that opening the introduction does not put the focus on them */}
          {!isMac() && <div className="no-drag absolute top-0 right-0 flex">
            {([['minimize', Minus], ['close', X]] as const).map(([action, Icon]) => <button key={action} type="button" aria-label={t(`window.${action}`)} onClick={() => windowAction(action)} className={cx('flex h-11 w-11 items-center justify-center text-ink-2 hover:bg-fill hover:text-ink', action === 'close' && 'hover:!bg-rec hover:!text-white')}><Icon size={15} aria-hidden /></button>)}
          </div>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
