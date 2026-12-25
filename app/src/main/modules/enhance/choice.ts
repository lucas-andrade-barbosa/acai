import { USUAL_TEMPLATE, type TemplateChoice, type TemplateSource } from '@shared/contracts/enhance'
import type { Id, Note } from '@shared/types'
import { fromJson } from '../../core/db'
import type { Rules } from './rules'
import type { Templates } from './templates'

/**
 * What is written down about a choice; names are looked up when it is shown, as they can change.
 * With `before`, it was picked for a writing that has not ended well, and `before` is about the notes that are there.
 */
export interface Remembered { templateId: Id | null; by: Exclude<TemplateSource['by'], 'gone'>; folderId?: Id; ruleId?: Id; before?: Remembered | null }
export const remember = ({ templateId, from }: TemplateChoice): Remembered => ({
  templateId, by: from.by === 'gone' ? 'note' : from.by, ...(from.by === 'folder' ? { folderId: from.folderId } : {}), ...(from.by === 'rule' ? { ruleId: from.rule.id } : {}),
})
/** The part that is about the notes that are there. */
export function aboutNotes(choice: string | null | undefined): Remembered | null {
  const kept = fromJson<Remembered | null>(choice, null)
  return kept && kept.before !== undefined ? kept.before : kept
}

type Known = Pick<Note, 'id' | 'aiDoc' | 'templateId' | 'title' | 'titleSource' | 'eventId' | 'source' | 'meta'>
interface Sources { store: Templates; rules: Rules; usual: Id }
/** `cameAlong`: how many earlier versions came with the note from another copy of the app. */
interface Written { choice?: string | null; written?: string; cameAlong: number }

/** The notes came from another app, and the AI of this one never wrote them, here or in the copy they were exported from. */
function brought(note: Known, { written, cameAlong }: Written): boolean {
  if (note.source !== 'import' || written || note.templateId) return false
  const from = (note.meta['transfer'] ?? {}) as { source?: unknown; template?: unknown }
  return from.source === undefined || (from.source === 'import' && !cameAlong && !from.template)
}

/**
 * The template a note is written with, and why, for the writer and for the interface alike. The first that applies decides:
 * what the person picked, what the notes there were written with, the folder, the person's rules, the usual one.
 * A new source is one more step in `fresh` and one more `by`.
 */
export function chooseTemplate(sources: Sources, note: Known, row: Written): TemplateChoice {
  const { store } = sources
  const lost = (id: Id | null): boolean => id !== null && !store.get(id)
  const next = note.aiDoc ? { next: true } : {}
  const picked = fromJson<Remembered | null>(row.choice, null)
  if (picked?.by === 'person' && !lost(picked.templateId) && (picked.before !== undefined || !note.aiDoc)) return { templateId: picked.templateId, from: { by: 'person' }, ...next }
  if (!note.aiDoc || brought(note, row)) return { ...fresh(sources, note), ...next }

  const kept = aboutNotes(row.choice)
  if (!kept) {
    // written before the reason was kept, by an earlier version or in another copy of the app: it stays as it was
    const { template } = (note.meta['transfer'] ?? {}) as { template?: unknown }
    return { templateId: note.templateId, from: { by: !note.templateId && typeof template === 'string' && lost(template) ? 'gone' : 'note' } }
  }
  if (lost(kept.templateId)) return { templateId: null, from: { by: 'gone' } }
  if (kept.by === 'person') return { templateId: kept.templateId, from: { by: 'person' } }
  // the reason is only told while it still holds: the folder, the rule or the usual template may be another by now
  const now = fresh(sources, note), same = remember(now)
  return kept.templateId === same.templateId && kept.by === same.by && kept.folderId === same.folderId && kept.ruleId === same.ruleId ? now : { templateId: kept.templateId, from: { by: 'note' } }
}

/** For notes that are still to be written. */
function fresh({ store, rules, usual }: Sources, note: Known): TemplateChoice {
  const folder = store.forNote(note.id)
  // a folder can ask for the usual one, and then no rule comes in between
  if (folder) return folder === USUAL_TEMPLATE ? usualTemplate(store, usual) : folder
  const rule = rules.forNote(note)
  return rule ? { templateId: rule.templateId, from: { by: 'rule', rule } } : usualTemplate(store, usual)
}
export const usualTemplate = (store: Templates, usual: Id): TemplateChoice => ({ templateId: store.get(usual)?.id ?? null, from: { by: 'usual' } })
