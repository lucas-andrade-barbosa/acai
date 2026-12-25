import type { ComponentType, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { NoteDetail } from '@shared/contracts/notes'
import type { Dict, Lang } from './i18n'

export interface Route { path: string; component: ComponentType<{ params: Record<string, string> }>; /** drawn without the sidebar, for the app's small windows */ bare?: boolean }
export interface NavItem { id: string; label: string; icon: LucideIcon; path: string; order: number }
export interface SettingsPage {
  id: string; label: string; icon: LucideIcon; order: number; group: 'personal' | 'app' | 'data' | 'team'; component: ComponentType
  /** how the keys of the words on this page start, for the settings search; all of the feature's words when left out */
  search?: string[]
  /** words a person may type for this page that it does not say, in both languages */
  keywords?: string
}
export interface Command { id: string; label: string; icon?: LucideIcon; keywords?: string; shortcut?: string; when?: (path: string) => boolean; run: () => void
  /** its keys also work with the palette open, which closes; a dialog or a menu keeps them */
  overPalette?: boolean
  /** its keys always work: with the palette open, which closes, and with a dialog or a menu open, which stay */
  always?: boolean
  /** set by the dispatcher: the keys are the ones in the shortcuts' own list, read as that list writes them */
  chosen?: boolean }
/** a panel beside a note: transcript, chat, comments */
export interface NotePanel { id: string; label: string; icon: LucideIcon; order: number; component: ComponentType<{ note: NoteDetail }> }
/** an entry in a note's menu */
export interface NoteAction { id: string; label: string; icon: LucideIcon; order: number; danger?: boolean; when?: (note: NoteDetail) => boolean; run: (note: NoteDetail) => void }
/** an entry for several notes at once, in the bar shown while notes are selected and in their context menu */
export interface BulkAction { id: string; label: string; icon: LucideIcon; order: number; danger?: boolean; when?: (noteIds: string[]) => boolean; run: (noteIds: string[]) => void }
/** a button in the bar that floats over selected text in a note */
export interface SelectionAction {
  id: string; label: string; icon: LucideIcon; order: number; when?: (note: NoteDetail) => boolean
  run: (selection: { note: NoteDetail; field: 'userDoc' | 'aiDoc'; markdown: string; /** puts Markdown where the selection was, as one step that can be undone */ replace: (markdown: string) => void }) => void
}

/** an entry in the editor's "/" menu; `words` are more ways to find it, in both languages */
export interface SlashEntry { id: string; label: string; icon: LucideIcon; words: string; run: () => void }
/** Something a person can connect that another feature sets up, as the Connections page lists it. */
export interface Connectable {
  id: string; name: string; description: string
  /** more ways to find it, in both languages */
  words: string
  /** what to say of it once connected; null while it is not */
  connected: string | null
  /** a mark beside the name, such as “Recommended” */
  tag?: string
  /** connected, but not working now */
  problem?: boolean
  /** listed only when asked for: behind the group's "other options" button, or found by searching */
  other?: boolean
  button: string
  open: () => void
}
/** A group of them, above the services of the Connections page. `label` heads it and `chip` filters by it: both are translation keys. */
export interface ConnectionGroup {
  id: string; order: number; label: string; chip: string
  /** the button that shows the `other` ones, and the one that hides them again */
  more?: [show: string, hide: string]
  /** a hook: `items` is undefined while loading; `dialog` is what the items' buttons open */
  useConnections: () => { items: Connectable[] | undefined; dialog: ReactNode; /** it could not be loaded */ failed?: boolean }
}
/**
 * What a feature adds to the interface. Labels are translation keys. Slots:
 * - `sidebar`: below the navigation · `sidebarFooter`: above the account row · `titleBar`: after the buttons on top, only while the sidebar is closed
 * - `home`: blocks on the home page · `noteHeader`: chips under a note's title · `noteFooter`: the bar floating under a note (with `data-stays` it is seen also in a narrow window with a panel open)
 * - `noteBelow`: after a note's text
 * - `templateRow`, `recipeRow`: a control beside each note template and chat recipe in settings · `templatesBelow`, `recipesBelow`: after those lists
 * - `overlay`: always mounted (dialogs, palettes, listeners)
 */
export interface UiModule {
  id: string
  strings?: Record<Lang, Dict>
  routes?: Route[]
  nav?: NavItem[]
  settings?: SettingsPage[]
  connections?: ConnectionGroup
  commands?: Command[]
  notePanels?: NotePanel[]
  noteActions?: NoteAction[]
  selectionActions?: SelectionAction[]
  bulkActions?: BulkAction[]
  /** a hook: called while the editor's "/" menu is open, for what the feature adds to it */
  useSlashEntries?: (note: NoteDetail) => SlashEntry[]
  slots?: Partial<{
    sidebar: Slot; sidebarFooter: Slot; titleBar: Slot; home: Slot; overlay: Slot
    noteHeader: Slot<{ note: NoteDetail }>; noteBelow: Slot<{ note: NoteDetail }>; noteFooter: Slot<{ note: NoteDetail }>
    templateRow: Slot<{ item: OwnText }>; recipeRow: Slot<{ item: OwnText }>; templatesBelow: Slot; recipesBelow: Slot
  }>
}
/** A template or a recipe in its list; `builtin` when it is as it came with the app. */
export interface OwnText { id: string; name: string; builtin: boolean }
export interface Slot<P = object> { order: number; component: (props: P) => ReactNode }
export const defineUi = (m: UiModule): UiModule => m
