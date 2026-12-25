import { addStrings } from './i18n'
import type { UiModule } from './module'

/**
 * Every folder in modules/ with an index.tsx is a feature. Kept apart from module.ts because features import that file:
 * from here, only use these lists while rendering, never at the top level of a feature.
 */
const found = import.meta.glob<UiModule>('../modules/*/index.tsx', { eager: true, import: 'default' })
export const modules: UiModule[] = Object.values(found)
for (const m of modules) if (m.strings) addStrings(m.strings)

const byOrder = <T extends { order: number }>(items: T[]): T[] => items.sort((a, b) => a.order - b.order)
export const routes = modules.flatMap((m) => m.routes ?? [])
export const navItems = byOrder(modules.flatMap((m) => m.nav ?? []))
export const settingsPages = byOrder(modules.flatMap((m) => m.settings ?? []))
export const connectionGroups = byOrder(modules.flatMap((m) => m.connections ?? []))
export const commands = modules.flatMap((m) => m.commands ?? [])
export const notePanels = byOrder(modules.flatMap((m) => m.notePanels ?? []))
export const noteActions = byOrder(modules.flatMap((m) => m.noteActions ?? []))
export const selectionActions = byOrder(modules.flatMap((m) => m.selectionActions ?? []))
export const bulkActions = byOrder(modules.flatMap((m) => m.bulkActions ?? []))
type Slots = Required<NonNullable<UiModule['slots']>>
/** what modules put in a slot, in order */
export function slots<K extends keyof Slots>(name: K): { id: string; order: number; component: Slots[K]['component'] }[] {
  const found = modules.flatMap((m) => {
    const slot = m.slots?.[name] as Slots[K] | undefined
    return slot ? [{ id: m.id, order: slot.order, component: slot.component as Slots[K]['component'] }] : []
  })
  return found.sort((a, b) => a.order - b.order)
}
