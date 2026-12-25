import type { ButtonHTMLAttributes, ComponentProps, ReactNode, Ref } from 'react'
import { Component, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog as D } from '@base-ui/react/dialog'
import { Menu as M } from '@base-ui/react/menu'
import { Popover as P } from '@base-ui/react/popover'
import { Select as S } from '@base-ui/react/select'
import { Switch as Sw } from '@base-ui/react/switch'
import { Tooltip as T } from '@base-ui/react/tooltip'
import { Check, ChevronDown, X, type LucideIcon } from 'lucide-react'
import { create } from 'zustand'
import { t } from '../core/i18n'
import { keyLabel } from '../core/platform'

/** Only joins the names: of two colours given to one element, the stylesheet's order decides which is seen, so give each state its own. */
export const cx = (...c: (string | false | null | undefined)[]): string => c.filter(Boolean).join(' ')
const pop = 'rounded-xl bg-elevated text-ink shadow-pop border border-line outline-none transition-[opacity,scale] duration-150 ease-out data-[starting-style]:opacity-0 data-[starting-style]:scale-[.98] data-[ending-style]:opacity-0'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'soft' | 'ghost' | 'danger'; size?: 'sm' | 'md'; icon?: LucideIcon; ref?: Ref<HTMLButtonElement> }
const VARIANT = {
  primary: 'bg-primary text-ink-inv hover:bg-primary-hover', soft: 'bg-fill hover:bg-fill-hover', ghost: 'hover:bg-fill text-ink-2 hover:text-ink', danger: 'bg-danger-soft text-danger hover:brightness-110',
}
export function Button({ variant = 'soft', size = 'md', icon: Icon, className, children, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} className={cx('inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-45',
      size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3.5 text-[13px]', VARIANT[variant], className)}>
      {Icon && <Icon size={size === 'sm' ? 13 : 15} aria-hidden />}{children}
    </button>
  )
}
/** An icon-only button. The label is its accessible name and its tooltip. */
export function IconButton({ icon: Icon, label, active, className, size = 16, ...rest }: Omit<ButtonProps, 'icon' | 'size'> & { icon: LucideIcon; label: string; active?: boolean; size?: number }) {
  return (
    <Tooltip text={label}>
      <button type="button" aria-label={label} aria-pressed={active} {...rest} className={cx('inline-flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-fill hover:text-ink disabled:pointer-events-none disabled:opacity-40', active ? 'bg-fill text-ink' : 'text-ink-2', className)}>
        <Icon size={size} aria-hidden />
      </button>
    </Tooltip>
  )
}
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <T.Root>
      <T.Trigger render={<span className="inline-flex" />} delay={450}>{children}</T.Trigger>
      <T.Portal><T.Positioner sideOffset={6} className="z-50"><T.Popup className="rounded-md bg-primary px-2 py-1 text-[12px]/4 text-ink-inv">{text}</T.Popup></T.Positioner></T.Portal>
    </T.Root>
  )
}
const field = 'w-full rounded-lg border border-line bg-fill px-3 text-[13px] text-ink placeholder:text-ink-3 outline-none focus:border-line-strong focus:bg-raised disabled:opacity-50'
export const Input = ({ className, ...p }: ComponentProps<'input'>) => <input {...p} className={cx(field, 'h-8', className)} />
export const Textarea = ({ className, ...p }: ComponentProps<'textarea'>) => <textarea {...p} className={cx(field, 'min-h-20 resize-y py-2 leading-5', className)} />
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return <label className="block space-y-1.5"><span className="block text-[12px] font-medium text-ink-2">{label}</span>{children}{error ? <span role="alert" className="block text-[12px] text-danger">{error}</span> : hint && <span className="block text-[12px] text-ink-3">{hint}</span>}</label>
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <Sw.Root checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled} className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-line-strong p-0.5 transition-colors data-[checked]:bg-accent data-[disabled]:opacity-45">
      <Sw.Thumb className="block size-4 rounded-full bg-white shadow-sm transition-transform data-[checked]:translate-x-4" />
    </Sw.Root>
  )
}
const trigger = 'inline-flex h-8 items-center justify-between gap-2 rounded-lg border border-line bg-fill px-3 text-[13px] hover:bg-fill-hover'
function SelectList({ options }: { options: { value: string; label: string }[] }) {
  return (
    <S.Portal><S.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50"><S.Popup data-menu className={cx(pop, 'max-h-80 min-w-[var(--anchor-width)] overflow-y-auto p-1')}>
      {options.map((o) => <S.Item key={o.value} value={o.value} className="flex h-8 items-center gap-2 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-fill"><S.ItemText className="flex-1">{o.label}</S.ItemText><S.ItemIndicator><Check size={14} aria-hidden /></S.ItemIndicator></S.Item>)}
    </S.Popup></S.Positioner></S.Portal>
  )
}
export function Select<V extends string>({ value, onChange, options, label, className }: { value: V; onChange: (v: V) => void; options: { value: V; label: string }[]; label: string; className?: string }) {
  return (
    <S.Root value={value} onValueChange={(v) => { if (v !== null) onChange(v as V) }} items={options}>
      <S.Trigger aria-label={label} className={cx(trigger, className)}><S.Value /><ChevronDown size={14} className="text-ink-3" aria-hidden /></S.Trigger>
      <SelectList options={options} />
    </S.Root>
  )
}
/** Several choices from one list, which stays open while they are made. `none` is shown when there are none. */
export function MultiSelect<V extends string>({ value, onChange, options, label, none, className }: { value: V[]; onChange: (v: V[]) => void; options: { value: V; label: string }[]; label: string; none: string; className?: string }) {
  const chosen = options.filter((o) => value.includes(o.value))
  return (
    <S.Root multiple value={value} onValueChange={(v) => onChange(v)} items={options}>
      <S.Trigger aria-label={label} className={cx(trigger, className)}><S.Value>{() => chosen.map((o) => o.label).join(', ') || none}</S.Value><ChevronDown size={14} className="shrink-0 text-ink-3" aria-hidden /></S.Trigger>
      <SelectList options={options} />
    </S.Root>
  )
}
export interface MenuEntry { label: string; icon?: LucideIcon; danger?: boolean; disabled?: boolean; shortcut?: string; run?: () => void; children?: MenuEntry[]; checked?: boolean; /** more about it, after the label */ hint?: string }
const itemClass = (e: MenuEntry): string => cx('flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-fill data-[disabled]:opacity-45', e.danger && 'text-danger')
const itemBody = (e: MenuEntry) => <>{e.icon && <e.icon size={15} className={e.danger ? '' : 'text-ink-2'} aria-hidden />}<span className="flex-1 truncate">{e.label}{e.hint && <span className="text-ink-3"> · {e.hint}</span>}</span>{e.checked && <Check size={14} aria-hidden />}{e.shortcut && <kbd className="font-sans text-[11px] text-ink-3">{keyLabel(e.shortcut)}</kbd>}</>
/** `'-'` draws a separator. */
export function MenuItems({ items }: { items: (MenuEntry | '-')[] }): ReactNode {
  return items.map((e, i) => e === '-' ? <M.Separator key={i} className="mx-2 my-1 h-px bg-line" /> : e.children ? (
    <M.SubmenuRoot key={i}><M.SubmenuTrigger className={itemClass(e)}>{itemBody(e)}</M.SubmenuTrigger>
      <M.Portal><M.Positioner className="z-50"><M.Popup data-menu className={cx(pop, 'max-h-96 min-w-44 overflow-y-auto p-1')}><MenuItems items={e.children} /></M.Popup></M.Positioner></M.Portal></M.SubmenuRoot>
  ) : <M.Item key={i} disabled={e.disabled} onClick={e.run} className={itemClass(e)}>{itemBody(e)}</M.Item>)
}
export function Menu({ trigger, items, align = 'start', side = 'bottom' }: { trigger: ComponentProps<typeof M.Trigger>['render']; items: (MenuEntry | '-')[]; align?: 'start' | 'end'; side?: 'bottom' | 'top' | 'right' }) {
  return (
    <M.Root><M.Trigger render={trigger} />
      <M.Portal><M.Positioner align={align} side={side} sideOffset={4} className="z-50"><M.Popup data-menu className={cx(pop, 'max-h-[70vh] min-w-48 overflow-y-auto p-1')}><MenuItems items={items} /></M.Popup></M.Positioner></M.Portal>
    </M.Root>
  )
}
export function Popover({ trigger, children, align = 'start', className, open, onOpenChange }: { trigger: ComponentProps<typeof P.Trigger>['render']; children: ReactNode; align?: 'start' | 'center' | 'end'; className?: string; open?: boolean; onOpenChange?: (o: boolean) => void }) {
  return (
    <P.Root open={open} onOpenChange={onOpenChange}><P.Trigger render={trigger} />
      <P.Portal><P.Positioner align={align} sideOffset={6} className="z-50"><P.Popup data-menu="panel" className={cx(pop, 'p-3', className)}>{children}</P.Popup></P.Positioner></P.Portal>
    </P.Root>
  )
}
const backdrop = 'fixed inset-0 z-40 bg-black/35 transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0'
// in the middle, and higher only by what a notice would cover
const sheet = cx(pop, 'fixed top-1/2 left-1/2 z-50 max-h-[min(86vh,calc(100vh-var(--toasts,0px)-1rem))] w-[min(92vw,var(--w))] -translate-x-1/2 translate-y-[min(-50%,calc(50vh-var(--toasts,0px)-0.5rem-100%))] overflow-y-auto rounded-2xl p-5')
/** When the room for notices last changed, which can move a dialog. */
let moved = -Infinity
/** A click outside a dialog that has just moved was meant for something in it: it closes nothing. */
export const slipped = (why: { reason: string }): boolean => why.reason === 'outside-press' && performance.now() - moved < 600
/** True while a dialog covers the page. */
export const dialogOpen = (): boolean => !!document.querySelector('[data-modal][data-open]')
export function Dialog({ open, onClose, title, description, children, footer, width = 480 }: { open: boolean; onClose: () => void; title: string; description?: string; children?: ReactNode; footer?: ReactNode; width?: number }) {
  return (
    <D.Root open={open} onOpenChange={(o, why) => { if (!o && !slipped(why)) onClose() }}>
      <D.Portal><D.Backdrop className={backdrop} /><D.Popup data-modal className={sheet} style={{ '--w': `${width}px` } as React.CSSProperties}>
        <D.Title className="text-[16px]/6 font-semibold">{title}</D.Title>
        {description && <D.Description className="mt-1 text-[13px] text-ink-2">{description}</D.Description>}
        {children && <div className="mt-4">{children}</div>}
        {footer && <div className="mt-5 flex justify-end gap-2">{footer}</div>}
      </D.Popup></D.Portal>
    </D.Root>
  )
}

interface Ask { title: string; body?: string; confirm: string; /** instead of "Cancel" */ cancel?: string; danger?: boolean; /** something more that can be ticked; off until the person does */ also?: { label: string; set(on: boolean): void }; resolve: (yes: boolean) => void }
const useAsk = create<{ ask: Ask | null }>(() => ({ ask: null }))
/** `if (await confirm({ title, confirm: 'Delete', danger: true })) ...` */
export const confirm = (a: Omit<Ask, 'resolve'>): Promise<boolean> => new Promise((resolve) => useAsk.setState({ ask: { ...a, resolve } }))
export function ConfirmHost() {
  const ask = useAsk((s) => s.ask)
  const [last, setLast] = useState<Ask | null>(null)
  if (ask && ask !== last) setLast(ask)
  const end = (yes: boolean) => { ask?.resolve(yes); useAsk.setState({ ask: null }) }
  return (
    <AlertDialog.Root open={!!ask} onOpenChange={(o) => { if (!o) end(false) }}>
      <AlertDialog.Portal><AlertDialog.Backdrop className={backdrop} /><AlertDialog.Popup data-modal className={sheet} style={{ '--w': '400px' } as React.CSSProperties}>
        <AlertDialog.Title className="text-[16px]/6 font-semibold">{last?.title}</AlertDialog.Title>
        {last?.body && <AlertDialog.Description className="mt-1 text-[13px] text-ink-2">{last.body}</AlertDialog.Description>}
        {last?.also && <label className="mt-3 flex items-start gap-2 text-[13px]"><input type="checkbox" onChange={(e) => last.also!.set(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />{last.also.label}</label>}
        <div className="mt-5 flex justify-end gap-2"><Button variant="ghost" onClick={() => end(false)}>{last?.cancel ?? t('common.cancel')}</Button><Button variant={last?.danger ? 'danger' : 'primary'} onClick={() => end(true)}>{last?.confirm}</Button></div>
      </AlertDialog.Popup></AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

interface Toast { id: number; text: string; tone: 'info' | 'error'; action?: { label: string; run: () => void }; /** set when the person can close it */ close?: () => void; /** waits for the person to close it */ stays: boolean; /** where the fields it is about are */ about?: Element }
const useToasts = create<{ toasts: Toast[] }>(() => ({ toasts: [] }))
let nextToast = 1
/** Those on the screen: they are held back while the mouse is down or a menu is open, and none is dropped before it was there to be read. */
let shown: Toast[] = []
/** `stays` keeps it until the person closes it, for what is said only once. Errors can be closed too; `about` is for `toastError`. */
export function toast(text: string, opts: { tone?: Toast['tone']; action?: Toast['action']; ms?: number; stays?: boolean; about?: Element | null } = {}): void {
  const id = nextToast++, stays = opts.stays ?? false, about = opts.about
  const close = () => useToasts.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }))
  const action = opts.action && { label: opts.action.label, run: () => { opts.action!.run(); close() } }
  const next: Toast = { id, text, stays, tone: opts.tone ?? 'info', ...(action ? { action } : {}), ...(stays || opts.tone === 'error' ? { close } : {}), ...(about ? { about } : {}) }
  // four at most, but newer ones never push out one that waits to be closed or to be shown
  useToasts.setState((s) => ({ toasts: [...s.toasts, next].filter((x, i, all) => x.stays || !shown.includes(x) || i >= all.length - 4) }))
  // it goes with its fields, when their screen or dialog is left. One that closes together with the failure would take it away unread
  const watch = () => {
    if (!about?.isConnected || !useToasts.getState().toasts.includes(next)) return
    const left = new MutationObserver(() => { if (!about.isConnected) close() })
    left.observe(document.body, { childList: true, subtree: true })
    const off = useToasts.subscribe((s) => { if (!s.toasts.includes(next)) { left.disconnect(); off() } })
  }
  // one that is being pressed is still there when the press ends
  const end = (): void => { if (down) setTimeout(end, 100); else close() }
  // its time counts from when it shows
  const start = (): void => {
    if (holding()) { setTimeout(start, 100); return }
    if (!stays) setTimeout(end, opts.ms ?? (opts.tone === 'error' ? 8000 : 5000))
    if (about) setTimeout(watch, 500)
  }
  start()
}

/** What was pressed last, and whether the button of the mouse is still down. */
let pressed: Element | null = null, down = false
/**
 * Notices move the page, so none comes or goes under a press, or while a menu is open. In a panel that opens beside its button,
 * once something in it was pressed, they are the answer to that. A closed list of choices stays in the page, hidden: it is no open menu.
 */
const holding = (): boolean => down || (typeof document !== 'undefined' && [...document.querySelectorAll<HTMLElement>('[data-menu]')].some((m) => m.checkVisibility() && (m.dataset.menu !== 'panel' || !m.contains(pressed))))
const pointer = (e: Event): void => {
  if (e.type === 'pointerdown') { down = true; pressed = e.target instanceof Element ? e.target : null }
  // after the click it ends in. Every field that loses the focus says so here as well: only the window counts
  else if (e.type !== 'blur' || e.target === window) setTimeout(() => { down = false })
}

const TYPED = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="search"]), textarea, select'
/** The fields of what was pressed last, until something is typed: a failure that comes then is about them. */
let sent: Element | null = null
const press = (e: Event): void => {
  if (e instanceof KeyboardEvent && e.key !== 'Enter') return
  pressed = e.target instanceof Element ? e.target : null
  const group = e.target instanceof Element && e.target.closest('form, section, [data-modal]')
  sent = group && group.querySelector(TYPED) ? group : null
}
const correct = (e: Event): void => {
  if (!(e.target instanceof Element) || !e.target.matches(TYPED)) return
  const typed = e.target
  sent = null
  const about = (x: Toast) => shown.includes(x) && !!x.about?.contains(typed)
  if (shown.some(about)) useToasts.setState((s) => ({ toasts: s.toasts.filter((x) => !about(x)) }))
}
/**
 * Shows why something failed, in the person's language when the error has a known code. One about fields that were just sent goes when
 * one of them is corrected, or when their screen or dialog is left.
 */
export function toastError(e: unknown): void {
  const code = (e as { code?: string }).code
  const known = code && t(`error.${code}`)
  toast(known && known !== `error.${code}` ? known : e instanceof Error ? e.message : String(e), { tone: 'error', about: sent?.isConnected ? sent : null })
}
/** Above a dialog's backdrop, which is at 40, and under dialogs and menus, which are at 50: a notice is read beside them and never covers their buttons. */
export const TOAST_LEVEL = 45
/**
 * Notices have a place of their own under the page, which gets shorter while there are any: they never cover something that can be
 * pressed. What is fixed to the window makes room with `--toasts`, their height.
 */
export function ToastHost() {
  const all = useToasts((s) => s.toasts)
  const [toasts, setToasts] = useState(all)
  useEffect(() => {
    shown = toasts
    if (toasts === all) return
    let wait: ReturnType<typeof setTimeout> | undefined
    const show = () => { if (holding()) wait = setTimeout(show, 100); else setToasts(all) }
    show()
    return () => clearTimeout(wait)
  }, [all, toasts])
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current!, root = document.documentElement
    const tell = () => {
      const now = `${el.offsetHeight}px`
      if (root.style.getPropertyValue('--toasts') !== now) { root.style.setProperty('--toasts', now); moved = performance.now() }
    }
    tell()
    const sizes = new ResizeObserver(tell)
    sizes.observe(el)
    const on = { capture: true }
    const presses = ['pointerdown', 'pointerup', 'pointercancel', 'blur']
    for (const x of presses) window.addEventListener(x, pointer, on)
    window.addEventListener('click', press, on)
    window.addEventListener('keydown', press, on)
    // after the page has taken what was typed: a render before that would put the old text back in the field
    window.addEventListener('input', correct)
    return () => { for (const x of presses) window.removeEventListener(x, pointer, on); window.removeEventListener('click', press, on); window.removeEventListener('keydown', press, on); window.removeEventListener('input', correct); sizes.disconnect(); root.style.removeProperty('--toasts') }
  }, [])
  // one that does not fit is read from its beginning
  useLayoutEffect(() => {
    const el = box.current!, last = el.firstElementChild
    if (last) el.scrollTop = last.clientHeight > el.clientHeight - 24 ? el.scrollTop + last.getBoundingClientRect().top - el.getBoundingClientRect().top - 8 : 0
  }, [toasts])
  return (
    // always there: a live region has to exist before its text does. Newest first and drawn upwards, so that when they do not all fit the newest shows
    <div ref={box} data-toasts aria-live="polite" style={{ zIndex: TOAST_LEVEL }} className={cx('relative flex max-h-[45vh] shrink-0 flex-col-reverse items-center gap-2 overflow-y-auto px-4', toasts.length > 0 && 'pt-2 pb-4')}>
      {toasts.toReversed().map((x) => (
        // round ends on one line; on several, corners that leave the text whole
        // one that is over goes at once, and only its room waits: its button is never pressed in place of a newer one's
        <div key={x.id} role={x.tone === 'error' ? 'alert' : 'status'} className={cx(!all.includes(x) && 'invisible', 'flex max-w-[min(100%,520px)] shrink-0 items-center gap-3 bg-primary py-2 pr-2 pl-4 text-[13px] text-ink-inv shadow-pop', x.stays ? 'rounded-2xl' : 'rounded-[20px]')}>
          <span className="min-w-0 py-0.5 pr-2 break-words">{x.text}</span>
          {x.action && <button type="button" className="shrink-0 rounded-full bg-white/15 px-3 py-0.5 font-medium hover:bg-white/25 dark:bg-black/10" onClick={x.action.run}>{x.action.label}</button>}
          {x.close && <button type="button" aria-label={t('common.close')} className="inline-flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-white/15 dark:hover:bg-black/10" onClick={x.close}><X size={14} aria-hidden /></button>}
        </div>
      ))}
    </div>
  )
}

export const Spinner = ({ size = 16 }: { size?: number }) => <span role="status" aria-label={t('common.loading')} style={{ width: size, height: size }} className="inline-block animate-spin rounded-full border-2 border-line-strong border-t-ink-2" />
export const Chip = ({ icon: Icon, active, children, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; active?: boolean }) => <button type="button" {...p} className={cx('inline-flex h-7 max-w-60 items-center gap-1.5 rounded-full border border-line px-2.5 text-[12px] hover:bg-fill hover:text-ink', active ? 'bg-accent-soft text-ink' : 'text-ink-2', className)}>{Icon && <Icon size={13} aria-hidden />}<span className="truncate">{children}</span></button>
export function Empty({ icon: Icon, title, body, children }: { icon: LucideIcon; title: string; body?: string; children?: ReactNode }) {
  return <div className="flex flex-col items-center px-6 py-20 text-center"><Icon size={34} strokeWidth={1.4} className="text-ink-3" aria-hidden /><p className="mt-4 font-medium">{title}</p>{body && <p className="mt-1 max-w-sm text-[13px] text-ink-2">{body}</p>}{children && <div className="mt-4">{children}</div>}</div>
}
/** The scrolling column every full page uses. */
export function Page({ title, actions, children, width = 660 }: { title?: string; actions?: ReactNode; children: ReactNode; width?: number }) {
  return <div className="h-full overflow-y-auto"><div className="mx-auto px-6 pt-4 pb-32" style={{ maxWidth: width + 48 }}>{title && <header className="mb-5 flex items-center justify-between gap-4"><h1 className="font-serif text-[25px]/8 font-medium">{title}</h1><div className="flex gap-2">{actions}</div></header>}{children}</div></div>
}
/** Settings building blocks: a titled card of rows. */
export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <section className="mb-7"><h2 className="text-[14px] font-semibold">{title}</h2>{description && <p className="mt-0.5 text-[12px] text-ink-2">{description}</p>}<div className="mt-3 divide-y divide-line rounded-xl border border-line bg-raised">{children}</div></section>
}
/** A word or two beside a name. */
export function Tag({ children }: { children: ReactNode }) {
  return <span className="ml-2 inline-block rounded-full bg-tint px-2 align-middle text-[11px]/[18px] font-medium text-ink-2">{children}</span>
}
export function Row({ label, tag, hint, children }: { label: string; tag?: string | undefined; hint?: string; children?: ReactNode }) {
  return <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5"><div className="min-w-32 flex-1"><p className="text-[13px] font-medium">{label}{tag && <Tag>{tag}</Tag>}</p>{hint && <p className="mt-0.5 text-[12px] text-ink-2">{hint}</p>}</div><div className="flex shrink-0 items-center gap-2">{children}</div></div>
}
const AVATAR = ['#7a3f98', '#3f6d98', '#98603f', '#3f9873', '#983f66', '#6f7a2f']
export function Avatar({ name, size = 24 }: { name: string; size?: number }) {
  const n = [...name].reduce((a, c) => (a * 31 + c.codePointAt(0)!) >>> 0, 7)
  return <span aria-hidden style={{ width: size, height: size, background: AVATAR[n % AVATAR.length], fontSize: size * 0.46 }} className="inline-flex shrink-0 items-center justify-center rounded-md font-serif font-semibold text-white">{(name.trim()[0] ?? '?').toUpperCase()}</span>
}
/** Keeps one broken feature from blanking the window. */
export class Boundary extends Component<{ children: ReactNode; label?: string }, { error: Error | null }> {
  override state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  override render() {
    if (!this.state.error) return this.props.children
    return <div role="alert" className="m-4 rounded-xl border border-line bg-raised p-4 text-[13px]"><p className="font-medium">{t('common.crashed')}</p><p className="selectable mt-1 text-ink-2">{this.state.error.message}</p><Button size="sm" className="mt-3" onClick={() => this.setState({ error: null })}>{t('common.retry')}</Button></div>
  }
}
