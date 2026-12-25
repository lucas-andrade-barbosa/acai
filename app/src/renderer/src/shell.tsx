import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Minus, PanelLeft, Settings as Cog, Square, X } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { useEvent } from './core/api'
import { useT } from './core/i18n'
import { isMac, keyLabel, mainKey } from './core/platform'
import { navItems, routes, settingsPages, slots } from './core/registry'
import { go, matchPath, useRouter } from './core/router'
import { searchSettings } from './core/settings-search'
import { useSetting } from './core/settings'
import { windowAction } from './core/window'
import { Boundary, ConfirmHost, cx, Empty, IconButton, Input, ToastHost } from './ui'

function useTheme(): void {
  const [theme] = useSetting<'system' | 'light' | 'dark'>('app.theme')
  // before anything is drawn, so that the dark theme never starts with a flash of the light one
  useLayoutEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
}

/** The app's small windows start on a bare route; main's "go to" events are meant for the main window only. */
const isBare = (path: string): boolean => routes.some((r) => r.bare && matchPath(r.path, path))
const smallWindow = (): boolean => isBare(decodeURI(window.location.hash.slice(1)) || '/')

const WIDTH = { min: 160, max: 360, initial: 192 }
/** The line between the sidebar and the page: drag it, or focus it and use the arrow keys. */
function Resizer({ width, onChange }: { width: number; onChange: (w: number) => void }) {
  const { t } = useT()
  const from = useRef<{ x: number; width: number } | null>(null)
  const fit = (w: number) => Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, w)))
  // in a narrow window the sidebar is drawn narrower than the width remembered for it
  const drawn = (handle: Element) => (handle.parentElement as HTMLElement | null)?.offsetWidth ?? width
  const end = (x: number) => { if (from.current) onChange(fit(from.current.width + x - from.current.x)); from.current = null }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={t('nav.resizeSidebar')} aria-valuenow={width} aria-valuemin={WIDTH.min} aria-valuemax={WIDTH.max} tabIndex={0}
      className="no-drag absolute top-0 -right-[3px] z-20 h-full w-1.5 cursor-col-resize outline-none hover:bg-accent-soft focus-visible:bg-accent-soft"
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, width: drawn(e.currentTarget) } }}
      onPointerMove={(e) => { const aside = e.currentTarget.parentElement; if (from.current && aside) aside.style.width = `${fit(from.current.width + e.clientX - from.current.x)}px` }}
      onPointerUp={(e) => end(e.clientX)} onPointerCancel={(e) => end(e.clientX)}
      onDoubleClick={() => onChange(WIDTH.initial)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0
        if (step) { e.preventDefault(); onChange(fit(drawn(e.currentTarget) + step)) }
      }} />
  )
}

/** Said once, above whatever page is open, so that what needs the network does not just seem broken. */
function Offline() {
  const { t } = useT()
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  return online ? null : <p role="status" className="shrink-0 border-b border-line bg-fill px-4 py-1.5 text-[12px] text-ink-2">{t('privacy.offline')}</p>
}

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const change = () => setMatches(mq.matches)
    mq.addEventListener('change', change)
    return () => mq.removeEventListener('change', change)
  }, [query])
  return matches
}

/** What keeps a screen mounted: its path, but one for all settings pages, so the search box keeps its words and the focus. */
const screenOf = (path: string): string => path.split('?')[0]!.replace(/^\/settings\/.*/, '/settings')

function Outlet() {
  const { t } = useT()
  const path = useRouter((s) => s.path)
  for (const r of routes) {
    const params = matchPath(r.path, path)
    if (params) return <Boundary key={screenOf(path)}><r.component params={params} /></Boundary>
  }
  return <Empty icon={X} title={t('nav.notFound')} />
}

function Sidebar({ onChoose }: { onChoose: () => void }) {
  const { t } = useT()
  const path = useRouter((s) => s.path)
  return (
    <nav aria-label={t('nav.sidebar')} className="flex h-full flex-col gap-0.5 overflow-hidden px-2 pb-2">
      {navItems.map((n) => {
        const on = path.split('?')[0] === n.path
        return <button key={n.id} type="button" aria-current={on ? 'page' : undefined} onClick={() => { go(n.path); onChoose() }} className={cx('flex h-7 items-center gap-2.5 rounded-lg px-2 text-left text-[13px] hover:bg-fill hover:text-ink', on ? 'bg-fill text-ink' : 'text-ink-2')}><n.icon size={15} aria-hidden />{t(n.label)}</button>
      })}
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto">{slots('sidebar').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}</div>
      {slots('sidebarFooter').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}
      <button type="button" onClick={() => go('/settings')} className="flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] text-ink-2 hover:bg-fill hover:text-ink"><Cog size={15} aria-hidden />{t('nav.settings')}</button>
    </nav>
  )
}

export function Shell() {
  const { t, lang } = useT()
  useTheme()
  const { path, index, stack, back, forward } = useRouter()
  const [open, setOpen] = useSetting<boolean>('app.sidebarOpen')
  const [width, setWidth] = useSetting<number>('app.sidebarWidth')
  const [small] = useState(smallWindow)
  // settings have a list of their own: on a narrow window the two side by side leave no room for the page
  const tight = useMedia('(max-width: 860px)') && path.startsWith('/settings')
  // the smallest windows have no room for the page beside it: there it is opened for one choice, and what is remembered stays as it was
  const narrow = useMedia('(max-width: 600px)')
  const [over, setOver] = useState(false)
  useEffect(() => { setOver(false) }, [path, narrow])
  const side = !tight && (narrow ? over : open)
  // the button that opens it is one inside it and another beside it: the focus goes from one to the other, unless it is somewhere else
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (narrow && document.activeElement === document.body) opener.current?.focus() }, [side, narrow])
  const toggle = useCallback(() => { if (narrow) setOver((x) => !x); else setOpen(!open) }, [narrow, open, setOpen])
  useEvent(appContract, 'navigate', ({ path }) => { if (!small) go(path) })
  useEffect(() => { document.documentElement.lang = lang }, [lang])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!mainKey(e) || e.altKey) return
      if (e.key === 's' && !e.shiftKey) { e.preventDefault(); if (!tight) toggle() }
      if (e.key === '[') { e.preventDefault(); back() }
      if (e.key === ']') { e.preventDefault(); forward() }
      if (e.key === ',') { e.preventDefault(); go('/settings') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tight, toggle, back, forward])

  if (isBare(path)) return <Outlet />
  const Title = (
    <div className="flex items-center gap-0.5">
      <IconButton ref={opener} icon={PanelLeft} label={`${t('nav.sidebar')} (${keyLabel('Ctrl+S')})`} aria-expanded={side} disabled={tight} onClick={toggle} />
      <IconButton icon={ArrowLeft} label={t('nav.back')} disabled={index === 0} onClick={back} />
      <IconButton icon={ArrowRight} label={t('nav.forward')} disabled={index >= stack.length - 1} onClick={forward} />
    </div>
  )
  return (
    <div className="flex h-full">
      {side && <aside style={{ width }} className="wider-than-buttons relative flex max-w-[calc(100vw-240px)] shrink-0 flex-col border-r border-line bg-side"><div className="drag title-bar clear-of-buttons flex shrink-0 items-center px-2">{Title}</div><Sidebar onChoose={() => setOver(false)} /><Resizer width={width} onChange={setWidth} /></aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className={cx('drag title-bar flex shrink-0 items-center justify-between', side ? 'pl-2' : 'clear-of-buttons')}>
          <div className="flex items-center">{!side && <>{Title}{slots('titleBar').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}</>}</div>
          {!isMac() && <div className="flex">
            {([['minimize', Minus], ['maximize', Square], ['close', X]] as const).map(([action, Icon]) => <button key={action} type="button" aria-label={t(`window.${action}`)} onClick={() => windowAction(action)} className={cx('flex h-11 w-11 items-center justify-center text-ink-2 hover:bg-fill hover:text-ink', action === 'close' && 'hover:!bg-rec hover:!text-white')}><Icon size={action === 'maximize' ? 12 : 15} aria-hidden /></button>)}
          </div>}
        </div>
        <Offline />
        <main className="min-h-0 flex-1"><Boundary key={screenOf(path)}><Outlet /></Boundary></main>
        <ToastHost />
      </div>
      {slots('overlay').map((s) => <Boundary key={s.id}><s.component /></Boundary>)}
      <ConfirmHost />
    </div>
  )
}

export function SettingsScreen({ params }: { params: Record<string, string> }) {
  const { t, lang } = useT()
  const [query, setQuery] = useState('')
  const found = searchSettings(query, lang)
  const page = settingsPages.find((p) => p.id === params.page) ?? settingsPages[0]
  return (
    <div className="flex h-full">
      <nav aria-label={t('nav.settings')} className="w-52 shrink-0 overflow-y-auto px-3 pt-2 pb-8">
        <Input type="search" aria-label={t('settings.search')} placeholder={t('settings.search')} value={query} onChange={(e) => setQuery(e.target.value)} className="mb-3"
          onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) go(`/settings/${found[0].id}`); if (e.key === 'Escape') setQuery('') }} />
        {!found.length && <p role="status" className="px-2 text-[12px] text-ink-3">{t('settings.search.none')}</p>}
        {(['personal', 'app', 'data', 'team'] as const).map((g) => {
          const pages = found.filter((p) => p.group === g)
          return pages.length > 0 && <div key={g} className="mb-4"><p className="px-2 pb-1 text-[11px] font-medium text-ink-3">{t(`settings.group.${g}`)}</p>
            {pages.map((p) => <button key={p.id} type="button" aria-current={p === page ? 'page' : undefined} onClick={() => go(`/settings/${p.id}`)} className={cx('flex min-h-7.5 w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left text-[13px]/5 hover:bg-fill hover:text-ink', p === page ? 'bg-fill text-ink' : 'text-ink-2')}><p.icon size={15} className="shrink-0" aria-hidden /><span className="min-w-0 break-words">{t(p.label)}</span></button>)}</div>
        })}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-[620px] px-6 pt-2 pb-24">{page && <Boundary key={page.id}><h1 className="mb-6 font-serif text-[25px]/8 font-medium">{t(page.label)}</h1><page.component /></Boundary>}</div></div>
    </div>
  )
}
