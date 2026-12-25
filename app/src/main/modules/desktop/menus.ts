import type { CalendarEvent } from '@shared/types'
import type { MainLang } from '../../core/lang'
import type { RecordingState } from '../../services'
import { strings, type Strings } from './strings'

/** The part of Electron's menu template we use, so menus can be built and tested without Electron. */
export interface Item {
  /** tells apart two entries that read the same, so a changed list is noticed */
  id?: string
  label?: string; type?: 'separator'; enabled?: boolean; visible?: boolean; accelerator?: string
  role?: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'selectAll' | 'close' | 'minimize' | 'zoomIn' | 'zoomOut' | 'resetZoom' | 'togglefullscreen' | 'reload' | 'toggleDevTools'
    | 'about' | 'services' | 'hide' | 'hideOthers' | 'unhide' | 'window' | 'zoom' | 'front'
  submenu?: Item[]; click?: () => void
}
const sep: Item = { type: 'separator' }
/** Windows reads a single `&` as a keyboard mnemonic. */
const literal = (text: string): string => text.replaceAll('&', '&&')
const clip = (text: string, max = 40): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)

export interface TrayInput {
  lang: MainLang; now: number; recording: RecordingState | null
  events: CalendarEvent[]
  /** true while the app is locked: meeting titles stay out of the menu */
  hideTitles: boolean
  /** until when notices are paused; absent without the notifications feature */
  notices?: { until: number | null }
  /** whether a new version can be looked for */
  updates?: boolean
}
export interface TrayActions { open(): void; newNote(): void; event(id: string): void; record(): void; pause(): void; resume(): void; stop(): void; settings(): void; quit(): void; pauseNotices(until: number): void; resumeNotices(): void; checkUpdates(): void }

const day = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)

/** The next meetings of today and tomorrow, at most five. */
export function upcomingItems(input: TrayInput, s: Strings, open: (id: string) => void): Item[] {
  const tomorrow = new Date(day(input.now)); tomorrow.setDate(tomorrow.getDate() + 1)
  const events = input.events
    .filter((e) => !e.allDay && e.status !== 'cancelled' && e.endsAt > input.now && day(e.startsAt) <= tomorrow.getTime())
    .sort((a, b) => a.startsAt - b.startsAt).slice(0, 5)
  let shown = ''
  return events.flatMap((e) => {
    const started = e.startsAt <= input.now
    const group = started ? s.now : day(e.startsAt) === day(input.now) ? s.today : s.tomorrow
    const header: Item[] = group === shown ? [] : [{ label: group, enabled: false }]
    shown = group
    const time = new Date(e.startsAt).toLocaleTimeString(input.lang, { hour: '2-digit', minute: '2-digit' })
    return [...header, { id: `event:${e.id}`, label: literal(`${time}  ${clip(input.hideTitles || !e.title ? s.meeting : e.title)}`), click: () => open(e.id) }]
  })
}

/** when the next working day begins; in the small hours that is this same morning */
export function nextMorning(now: number): number {
  const t = new Date(now)
  if (t.getHours() >= 7) t.setDate(t.getDate() + 1)
  return t.setHours(7, 0, 0, 0)
}

function noticeItems(input: TrayInput, s: Strings, actions: TrayActions): Item[] {
  if (!input.notices) return []
  const { until } = input.notices
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(input.lang, { hour: '2-digit', minute: '2-digit' })
  if (until === null) {
    const morning = nextMorning(input.now)
    return [
      { label: s.pauseHour, click: () => actions.pauseNotices(Date.now() + 3_600_000) },
      { label: day(morning) === day(input.now) ? s.pauseUntil(clock(morning)) : s.pauseTomorrow, click: () => actions.pauseNotices(nextMorning(Date.now())) },
    ]
  }
  const tomorrow = new Date(input.now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const label = day(until) === day(input.now) ? s.pausedUntil(clock(until))
    : day(until) === day(tomorrow.getTime()) ? s.pausedUntilTomorrow(clock(until))
    : s.pausedUntil(new Date(until).toLocaleString(input.lang, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))
  return [{ label, enabled: false }, { label: s.resumeNotices, click: actions.resumeNotices }]
}

export function trayMenu(input: TrayInput, actions: TrayActions): Item[] {
  const s = strings(input.lang)
  const events = upcomingItems(input, s, actions.event)
  const { recording } = input
  const controls: Item[] = recording === null ? [] : recording === 'idle' ? [{ label: s.record, click: actions.record }] : [
    recording === 'paused' ? { label: s.resume, click: actions.resume } : { label: s.pause, enabled: recording === 'recording', click: actions.pause },
    { label: s.stop, enabled: recording !== 'stopping', click: actions.stop },
  ]
  return [
    { label: s.open, click: actions.open }, { label: s.newNote, click: actions.newNote }, ...controls,
    ...(events.length ? [sep, ...events] : []),
    sep, ...noticeItems(input, s, actions), ...(input.updates ? [{ label: s.checkUpdates, click: actions.checkUpdates }] : []),
    { label: s.settings, click: actions.settings }, { label: s.quit, click: actions.quit },
  ]
}

/** The picture beside the clock. macOS takes a "Template" one, black on nothing, and paints it for a light or dark bar. */
export const trayIcon = (platform: NodeJS.Platform, recording: boolean): string =>
  `tray${recording ? '-rec' : ''}${platform === 'darwin' ? 'Template' : ''}.png`

export function appMenu(lang: MainLang, dev: boolean, actions: { newNote(): void; settings(): void; quit(): void }, platform: NodeJS.Platform = process.platform): Item[] {
  const s = strings(lang)
  const mac = platform === 'darwin'
  const newNote: Item = { label: s.newNote, accelerator: 'CmdOrCtrl+Shift+N', click: actions.newNote }
  const settings: Item = { label: mac ? s.macSettings : s.settings, accelerator: 'CmdOrCtrl+,', click: actions.settings }
  const close: Item = { label: s.close, role: 'close' }
  // never the `quit` role: ours asks first while something is being recorded
  const quit: Item = { label: s.quit, accelerator: 'CmdOrCtrl+Q', click: actions.quit }
  // on macOS the first menu is the app's own, and it is where Settings and Quit live
  const own: Item = { label: 'Açaí', submenu: [
    { label: s.about, role: 'about' }, sep, settings, sep, { label: s.services, role: 'services' }, sep,
    { label: s.hide, role: 'hide' }, { label: s.hideOthers, role: 'hideOthers' }, { label: s.unhide, role: 'unhide' }, sep, quit,
  ] }
  return [
    ...(mac ? [own] : []),
    { label: s.file, submenu: mac ? [newNote, sep, close] : [newNote, settings, sep, close, quit] },
    { label: s.edit, submenu: [
      { label: s.undo, role: 'undo' }, { label: s.redo, role: 'redo' }, sep, { label: s.cut, role: 'cut' }, { label: s.copy, role: 'copy' },
      { label: s.paste, role: 'paste' }, { label: s.pastePlain, role: 'pasteAndMatchStyle' }, { label: s.selectAll, role: 'selectAll' },
    ] },
    { label: s.view, submenu: [
      // the second entry catches Ctrl+= without Shift
      { label: s.zoomIn, role: 'zoomIn' }, { label: s.zoomIn, role: 'zoomIn', accelerator: 'CmdOrCtrl+=', visible: false },
      { label: s.zoomOut, role: 'zoomOut' }, { label: s.zoomReset, role: 'resetZoom' }, sep, { label: s.fullScreen, role: 'togglefullscreen' },
      ...(dev ? [sep, { role: 'reload' }, { role: 'toggleDevTools' }] satisfies Item[] : []),
    ] },
    mac
      ? { label: s.window, role: 'window', submenu: [{ label: s.minimize, role: 'minimize' }, { label: s.zoomWindow, role: 'zoom' }, sep, { label: s.front, role: 'front' }] }
      : { label: s.window, submenu: [{ label: s.minimize, role: 'minimize' }] },
  ]
}

/** What Electron tells us about a right click. */
export interface ContextInfo {
  isEditable: boolean; selectionText: string; misspelledWord: string; dictionarySuggestions: string[]; linkURL: string
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }
}
export interface ContextActions { replace(word: string): void; addWord(word: string): void; copyText(text: string): void }

export function contextMenu(lang: MainLang, info: ContextInfo, actions: ContextActions): Item[] {
  const s = strings(lang)
  const groups: Item[][] = []
  if (info.isEditable && info.misspelledWord) groups.push([
    ...(info.dictionarySuggestions.length ? info.dictionarySuggestions.slice(0, 5).map((w) => ({ label: literal(w), click: () => actions.replace(w) })) : [{ label: s.noSuggestions, enabled: false }]),
    { label: s.addWord, click: () => actions.addWord(info.misspelledWord) },
  ])
  if (info.linkURL && /^(https?:|mailto:)/i.test(info.linkURL)) groups.push([{ label: s.copyLink, click: () => actions.copyText(info.linkURL) }])
  if (info.isEditable) groups.push([
    { label: s.cut, role: 'cut', enabled: info.editFlags.canCut }, { label: s.copy, role: 'copy', enabled: info.editFlags.canCopy },
    { label: s.paste, role: 'paste', enabled: info.editFlags.canPaste }, { label: s.pastePlain, role: 'pasteAndMatchStyle', enabled: info.editFlags.canPaste },
    { label: s.selectAll, role: 'selectAll', enabled: info.editFlags.canSelectAll },
  ])
  else if (info.selectionText.trim()) groups.push([{ label: s.copy, role: 'copy' }])
  return groups.flatMap((g, i) => (i ? [sep, ...g] : g))
}
