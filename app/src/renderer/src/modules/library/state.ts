import { create } from 'zustand'
import { MOST_NOTES } from '@shared/contracts/chat'
import { notesContract } from '@shared/contracts/notes'
import type { Folder, NoteSummary, Tag } from '@shared/types'
import { client, subscribe } from '../../core/api'
import { t } from '../../core/i18n'
import { go, matchPath, useRouter } from '../../core/router'
import { confirm, toast, toastError } from '../../ui'
import { inBatches } from './lists'

export const notes = client(notesContract)

/** one dialog of the library is open at a time */
export type LibraryDialog =
  | { kind: 'add-to-folder'; ids: string[] } | { kind: 'tags'; ids: string[] }
  | { kind: 'folder'; folder?: Folder; parentId?: string | null; addIds?: string[] } | { kind: 'move-folder'; folder: Folder } | { kind: 'tag'; tag: Tag }
interface LibraryState { folders: Folder[]; tags: Tag[]; favorites: NoteSummary[]; ready: boolean; dialog: LibraryDialog | null; /** the open note when it is in the trash, where it cannot be organised */ trashed: string | null; /** goes up each time the search box is asked for on its own page */ asked: number }
export const useLibrary = create<LibraryState>(() => ({ folders: [], tags: [], favorites: [], ready: false, dialog: null, trashed: null, asked: 0 }))
export const openDialog = (dialog: LibraryDialog | null): void => useLibrary.setState({ dialog })

/** The note on this page that folders, tags and favourites can be changed for. */
export function noteToOrganise(path = useRouter.getState().path): string | undefined {
  const id = matchPath('/note/:id', path)?.id
  return id === useLibrary.getState().trashed ? undefined : id
}
/** Goes to the search page; there, only to its box, which keeps what was typed. */
export function openSearch(): void {
  if (matchPath('/search', useRouter.getState().path)) useLibrary.setState((s) => ({ asked: s.asked + 1 }))
  else go('/search')
}

/** Keeps folders, tags and favourites in memory for the sidebar, menus and chips. */
export function followLibrary(): () => void {
  const load = async () => { try { const [folders, tags, favorites] = await Promise.all([notes.folders(), notes.tags(), notes.favorites()]); useLibrary.setState({ folders, tags, favorites, ready: true }) } catch (e) { toastError(e) } }
  const some = (key: 'folders' | 'tags' | 'favorites') => () => { (notes[key]() as Promise<never>).then((v) => useLibrary.setState({ [key]: v }), toastError) }
  void load()
  const favorites = some('favorites')
  const off = [
    subscribe(notesContract, 'foldersChanged', some('folders')), subscribe(notesContract, 'tagsChanged', some('tags')), subscribe(notesContract, 'favoritesChanged', favorites),
    // a favourite's title may have changed
    subscribe(notesContract, 'changed', ({ ids }) => { if (useLibrary.getState().favorites.some((f) => ids.includes(f.id))) favorites() }),
  ]
  return () => off.forEach((f) => f())
}

export const newNote = async (folderId?: string): Promise<void> => {
  try { const n = await notes.create(folderId ? { folderId } : {}); go(`/note/${n.id}`) } catch (e) { toastError(e) }
}
const undoable = (text: string, undo: () => Promise<unknown>): void => toast(text, { action: { label: t('common.undo'), run: () => { undo().catch(toastError) } }, ms: 8000 })

/**
 * Changes any number of notes, a batch at a time, and returns those that changed. `back` takes them all back with one "Undo";
 * when a batch fails, the message says how many went through and the "Undo" covers those.
 */
async function change(ids: string[], run: (some: string[]) => Promise<unknown>, said?: (n: number) => string, back?: (some: string[]) => Promise<unknown>): Promise<string[]> {
  const { done, error } = await inBatches(ids, run)
  if (error) toastError(error)
  const action = back && done.length ? { label: t('common.undo'), run: () => { void change(done, back) } } : undefined
  if (error && done.length) toast(t('library.partly', { done: done.length, n: ids.length }), { ...(action ? { action } : {}), ms: 15_000 })
  else if (!error && said) toast(said(done.length), action ? { action, ms: 8000 } : {})
  return done
}
const trash = (ids: string[]) => notes.trash({ ids })
const restore = (ids: string[]) => notes.restore({ ids })
export const trashNotes = (ids: string[]): Promise<string[]> => change(ids, trash, (n) => t('library.trashed', { n }), restore)
export const restoreNotes = (ids: string[]): Promise<string[]> => change(ids, restore, (n) => t('library.restored', { n }))
export async function destroyNotes(ids: string[]): Promise<string[]> {
  if (!(await confirm({ title: t('library.destroy.title', { n: ids.length }), body: t('library.destroy.body'), confirm: t('library.destroy'), danger: true }))) return []
  return change(ids, (some) => notes.destroy({ ids: some }))
}
export async function emptyTrash(): Promise<void> {
  if (!(await confirm({ title: t('library.emptyTrash.title'), body: t('library.destroy.body'), confirm: t('library.emptyTrash'), danger: true }))) return
  try { await notes.emptyTrash() } catch (e) { toastError(e) }
}
/** Ticks or unticks a tag on any number of notes. */
export const tagNotes = (ids: string[], tagId: string, on: boolean): Promise<string[]> => change(ids, (some) => notes.tagNotes({ ids: some, tagId, on }))
/** The summaries of any number of notes. */
export async function summariesOf(ids: string[]): Promise<NoteSummary[]> {
  const rows: NoteSummary[] = []
  const { error } = await inBatches(ids, async (some) => { rows.push(...await notes.summaries({ ids: some })) })
  if (error) throw error
  return rows
}
export async function addToFolder(ids: string[], folder: Folder): Promise<void> {
  try { const { added } = await notes.addToFolder({ ids, folderId: folder.id }); undoable(t('library.added', { n: ids.length, folder: folder.name }), () => added.length ? notes.removeFromFolder({ ids: added, folderId: folder.id }) : Promise.resolve()) } catch (e) { toastError(e) }
}
export async function removeFromFolder(ids: string[], folder: Folder): Promise<void> {
  try {
    const { removed } = await notes.removeFromFolder({ ids, folderId: folder.id })
    if (removed.length) undoable(t('library.removed', { n: removed.length, folder: folder.name }), () => notes.addToFolder({ ids: removed, folderId: folder.id }))
  } catch (e) { toastError(e) }
}
export const setFavorite = async (ids: string[], on: boolean): Promise<void> => { await change(ids, (some) => notes.setFavorite({ ids: some, on })) }
export async function deleteFolder(folder: Folder): Promise<void> {
  const { folders } = useLibrary.getState()
  const inside = folders.some((f) => f.parentId === folder.id)
  if (!(await confirm({ title: t('library.deleteFolder.title', { name: folder.name }), body: t(inside ? 'library.deleteFolder.nested' : 'library.deleteFolder.body'), confirm: t('library.deleteFolder'), danger: true }))) return
  try {
    await notes.deleteFolder({ id: folder.id })
    // only someone looking at it, or at a folder inside it, has to leave
    const open = matchPath('/folder/:id', useRouter.getState().path)?.id
    if (open && lineage(folders, open).some((f) => f.id === folder.id)) go('/')
  } catch (e) { toastError(e) }
}
export async function deleteTag(tag: Tag): Promise<void> {
  if (!(await confirm({ title: t('library.deleteTag.title', { name: tag.name }), body: t('library.deleteTag.body'), confirm: t('library.deleteTag'), danger: true }))) return
  try { await notes.deleteTag({ id: tag.id }); if (useRouter.getState().path === `/tag/${tag.id}`) go('/') } catch (e) { toastError(e) }
}

/** Folders in tree order, each with its depth. */
export function tree(folders: Folder[]): { folder: Folder; depth: number; children: boolean }[] {
  const by = new Map<string | null, Folder[]>()
  for (const f of folders) by.set(f.parentId, [...by.get(f.parentId) ?? [], f])
  const out: { folder: Folder; depth: number; children: boolean }[] = []
  const walk = (parent: string | null, depth: number) => { for (const f of by.get(parent) ?? []) { out.push({ folder: f, depth, children: by.has(f.id) }); walk(f.id, depth + 1) } }
  walk(null, 0)
  return out
}
/** The folder and everything above it, outermost first. */
export function lineage(folders: Folder[], id: string): Folder[] {
  const out: Folder[] = []
  for (let f = folders.find((x) => x.id === id); f; f = folders.find((x) => x.id === f!.parentId)) out.unshift(f)
  return out
}

/** Starts a conversation about the notes picked. The chat takes only so many, and says so instead of leaving some out. */
export function askAbout(ids: string[]): void {
  if (ids.length > MOST_NOTES) toast(t('library.ask.many', { n: ids.length, most: MOST_NOTES }), { tone: 'error' })
  else go(`/chat?notes=${ids.join()}`)
}
