import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Lock, Minus, X } from 'lucide-react'
import { useT } from '../../core/i18n'
import { isMac } from '../../core/platform'
import { windowAction } from '../../core/window'
import { Button, cx, Input } from '../../ui'
import { EraseForm } from './erase'
import { errorText, privacy, useLockState } from './shared'

let cover: HTMLElement | null = null
const EDITING = new Set(['a', 'c', 'v', 'x', 'z', 'q', 'w', 'arrowleft', 'arrowright', 'backspace', 'delete'])
/** While the screen is up no key reaches the app. Added when this file loads, ahead of the listeners features add later. */
function guard(e: KeyboardEvent): void {
  if (!cover) return
  e.stopImmediatePropagation()
  if (e.type !== 'keydown') return
  if (e.key === 'Tab') {
    e.preventDefault()
    const stops = [...cover.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
    const at = stops.indexOf(document.activeElement as HTMLElement)
    stops[at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus()
  } else if ((e.ctrlKey || e.metaKey) && !e.getModifierState('AltGraph') && !EDITING.has(e.key.toLowerCase()) && !forWindow(e)) e.preventDefault()
}
/** ⌘H, ⌘M and ⌃⌘F hide, minimise and enlarge the window on a Mac, and go on doing so while it is locked. */
const forWindow = (e: KeyboardEvent): boolean => isMac() && e.metaKey && (e.code === 'KeyH' || e.code === 'KeyM' || (e.ctrlKey && e.code === 'KeyF'))
for (const type of ['keydown', 'keypress', 'keyup'] as const) window.addEventListener(type, guard, true)

/** A layer of its own on the page. Everything else, open dialogs and menus included, is made inert. */
function Cover({ children }: { children: ReactNode }) {
  const [host] = useState(() => document.createElement('div'))
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const sealed = new Set<Element>()
    const flags = new MutationObserver(() => seal())
    const seal = (): void => {
      for (const el of document.body.children) {
        if (el === host) continue
        // a closing dialog may take the flag off again
        flags.observe(el, { attributeFilter: ['inert'] })
        if (!el.hasAttribute('inert')) { el.setAttribute('inert', ''); sealed.add(el) }
      }
    }
    const added = new MutationObserver(seal)
    document.body.append(host)
    cover = host
    seal()
    added.observe(document.body, { childList: true })
    return () => {
      added.disconnect(); flags.disconnect()
      for (const el of sealed) el.removeAttribute('inert')
      host.remove()
      cover = null
      before?.focus()
    }
  }, [host])
  return createPortal(children, host)
}

function useSecondsLeft(until: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()); if (Date.now() >= until) clearInterval(timer) }, 250)
    return () => clearInterval(timer)
  }, [until])
  return Math.max(0, Math.ceil((until - now) / 1000))
}

function Unlock({ waitMs, onForgot }: { waitMs: number; onForgot: () => void }) {
  const { t } = useT()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [until, setUntil] = useState(() => Date.now() + waitMs)
  const left = useSecondsLeft(until)
  const form = useRef<HTMLFormElement>(null)
  // autoFocus would run before the layer is on the page
  useEffect(() => { form.current?.querySelector('input')?.focus() }, [])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!password || left) return
    try {
      const r = await privacy.unlock({ password })
      setPassword('')
      setError(r.ok ? null : t('error.password_wrong'))
      setUntil(Date.now() + r.waitMs)
    } catch (x) { setError(errorText(x)) }
  }
  const message = left ? t('privacy.screen.wait', { s: left }) : error
  return (
    <form ref={form} onSubmit={(e) => void submit(e)} className="flex w-full flex-col items-center gap-3">
      <Input type="password" aria-label={t('privacy.lock.password')} placeholder={t('privacy.lock.password')} autoComplete="current-password" maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} className="h-9 text-center" />
      <Button type="submit" variant="primary" className="w-full" disabled={!password || left > 0}>{t('privacy.screen.unlock')}</Button>
      <p role="alert" className="min-h-5 text-[12px] text-danger">{message}</p>
      <Button variant="ghost" size="sm" onClick={onForgot}>{t('privacy.screen.forgot')}</Button>
    </form>
  )
}

function Screen({ ready, waitMs }: { ready: boolean; waitMs: number }) {
  const { t } = useT()
  const [forgot, setForgot] = useState(false)
  return (
    <div role="dialog" aria-modal="true" aria-label={t('privacy.screen.title')} className="no-drag fixed inset-0 z-[100] flex flex-col bg-bg text-ink">
      <div className="drag title-bar flex shrink-0 justify-end">
        {!isMac() && ([['minimize', Minus], ['close', X]] as const).map(([action, Icon]) => <button key={action} type="button" aria-label={t(`window.${action}`)} onClick={() => windowAction(action)} className={cx('flex h-11 w-11 items-center justify-center text-ink-2 hover:bg-fill hover:text-ink', action === 'close' && 'hover:!bg-rec hover:!text-white')}><Icon size={15} aria-hidden /></button>)}
      </div>
      {ready && (
        <div className="flex min-h-0 flex-1 overflow-y-auto">
          <div className={cx('m-auto flex w-full flex-col items-center px-6 pb-11 text-center', forgot ? 'max-w-[420px]' : 'max-w-[320px]')}>
            <Lock size={30} strokeWidth={1.5} className="text-ink-3" aria-hidden />
            <h1 className="mt-4 mb-5 font-serif text-[23px]/8 font-medium">{t('privacy.screen.title')}</h1>
            {forgot ? (
              <><p className="mb-2 text-[13px]">{t('privacy.screen.forgot.body')}</p><p className="mb-4 text-[12px] text-ink-2">{t('privacy.erase.body')}</p>
                <div className="w-full"><EraseForm onCancel={() => setForgot(false)} cancelLabel={t('privacy.screen.back')} /></div></>
            ) : (
              <><Unlock waitMs={waitMs} onForgot={() => setForgot(true)} /><p className="mt-6 text-[12px] text-ink-3">{t('privacy.screen.honest')}</p></>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** Always mounted. It covers the window until main says the app is open. */
export function LockScreen() {
  const state = useLockState()
  if (state && !state.locked) return null
  return <Cover><Screen ready={!!state} waitMs={state?.waitMs ?? 0} /></Cover>
}
