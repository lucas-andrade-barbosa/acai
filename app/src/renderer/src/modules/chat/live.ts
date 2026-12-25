import { useMemo } from 'react'
import { create } from 'zustand'
import { chatContract, DOCUMENT_MIMES, IMAGE_MIMES, MAX_DOCUMENT_BYTES, MAX_FILE_BYTES, type ChatFile, type FileText, type MessageMeta, type Prepared, type Reach } from '@shared/contracts/chat'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { AppError } from '@shared/contract'
import { looksLikeTranscript } from '@shared/looks-like-transcript'
import { lineHref, noteHref, ownNotesHref } from '@shared/sources'
import type { ChatMessage, ChatScope, Citation, ChatThread, Id } from '@shared/types'
import { client, useEvent } from '../../core/api'
import { isAtEnd, useAtEnd } from '../../core/at-end'
import { useQuery } from '../../core/query'
import { useEffect, useRef, useState } from 'react'

export const chat = client(chatContract)
export const metaOf = (m: ChatMessage): MessageMeta => m.meta as MessageMeta
/** Where the passage is: the line in the transcript when there is one, else the notes it is in. */
export const sourcePath = (c: Citation): string => (c.segmentId ? lineHref(c.noteId, c.segmentId) : c.own ? ownNotesHref(c.noteId) : noteHref(c.noteId)).slice('acai:'.length)
/** the conversation last open beside each note, for as long as the window lives */
export const useOpen = create<Record<Id, Id | null>>(() => ({}))
/** The model and effort chosen for the next questions, kept until another is. Empty is the model from the settings. */
export const MODEL = 'chat.model'

export function useThread(id: Id | null): { thread: ChatThread | undefined; messages: ChatMessage[]; loading: boolean; error: Error | null } {
  const q = useQuery(id ? `chat:${id}` : null, () => chat.get({ id: id! }))
  const [news, setNews] = useState<{ id: Id | null; messages: ChatMessage[]; gone: Set<Id> }>({ id, messages: [], gone: new Set() })
  if (news.id !== id) setNews({ id, messages: [], gone: new Set() })
  useEvent(chatContract, 'message', (m) => { if (m.threadId === id) setNews((s) => ({ ...s, messages: [...s.messages.filter((x) => x.id !== m.id), m] })) })
  useEvent(chatContract, 'removed', ({ threadId, ids }) => { if (threadId === id) setNews((s) => ({ ...s, gone: new Set([...s.gone, ...ids]) })) })
  useEvent(chatContract, 'threadsChanged', () => { if (id) q.reload() })
  const messages = useMemo(() => {
    const byId = new Map((q.data?.messages ?? []).map((m) => [m.id, m]))
    // what arrived by event is at least as new as what was read, except once the answer is finished
    for (const m of news.messages) { const read = byId.get(m.id); if (!read || metaOf(read).state === 'writing') byId.set(m.id, m) }
    return [...byId.values()].filter((m) => !news.gone.has(m.id)).sort((a, b) => a.createdAt - b.createdAt || (a.role === b.role ? 0 : a.role === 'user' ? -1 : 1))
  }, [q.data, news])
  return { thread: q.data?.thread, messages, loading: q.loading, error: q.error }
}
export function useThreads(o: { noteId?: Id; query?: string; limit?: number }): { threads: ChatThread[]; loading: boolean } {
  const q = useQuery(`threads:${JSON.stringify(o)}`, () => chat.threads(o))
  useEvent(chatContract, 'threadsChanged', q.reload)
  return { threads: q.data ?? [], loading: q.loading }
}
export function useNames(scope: ChatScope | undefined, noteIds: Id[]): { scope: string | null; notes: Record<Id, string> } | undefined {
  const ids = [...new Set(noteIds)].sort()
  const { data, reload } = useQuery(`names:${JSON.stringify([scope, ids])}`, () => chat.names({ ...(scope ? { scope } : {}), noteIds: ids }))
  const renamed = () => { if (scope) reload() }
  useEvent(notesContract, 'foldersChanged', renamed); useEvent(peopleContract, 'changed', renamed)
  return data
}

/** The notes the next question about `scope` reaches, kept up to date while notes, folders and people change. */
export function useReach(scope: ChatScope): Reach | undefined {
  const { data, reload } = useQuery(`reach:${JSON.stringify(scope)}`, () => chat.reach({ scope }))
  const soon = useRef<ReturnType<typeof setTimeout>>(undefined)
  // a recording changes its note again and again
  const later = () => { clearTimeout(soon.current); soon.current = setTimeout(reload, 200) }
  useEffect(() => () => clearTimeout(soon.current), [])
  useEvent(notesContract, 'changed', later); useEvent(notesContract, 'foldersChanged', later); useEvent(peopleContract, 'changed', later)
  return data
}

type Screens = Record<string, () => Promise<unknown>>
/** Opens what an answer prepared in the screen that sends or creates it, filled in. Each belongs to its own module and is found when it is there. */
export async function openPrepared(p: Prepared, share: Screens = import.meta.glob('../connectors/common.ts'), events: Screens = import.meta.glob('../calendar/new-event-state.ts')): Promise<void> {
  const [load] = Object.values(p.kind === 'message' ? share : events)
  const { shareNote, newEvent } = (await load?.() ?? {}) as { shareNote?(noteId: Id, destination: null, message: object): void; newEvent?(proposal: object): void }
  if (p.kind === 'message') shareNote?.(p.noteId, null, { where: p.where === 'email' ? 'mail' : p.where, to: p.to, title: p.title, text: p.text, lines: p.lines })
  else newEvent?.({ title: p.title, startsAt: p.startsAt, endsAt: p.endsAt, guests: p.guests, location: p.location, description: p.text })
}

/** Stores what is still being typed in a note. The editor belongs to the notes module and is found when it is there. */
export async function saveEditors(found: Screens = import.meta.glob('../notes/autosave.ts')): Promise<void> {
  for (const load of Object.values(found)) {
    const { flushAll } = await load() as { flushAll(): Promise<boolean> }
    // an editor without it fails here, rather than letting its next save overwrite what is added
    if (!await flushAll()) throw new AppError('chat_unsaved', 'What was typed in the note could not be saved yet.')
  }
}

/** A file in the box. What only the window knows about it stays here and is not sent. */
export interface Attached extends ChatFile { id: string; /** when the file was last changed */ at?: number; /** text pasted in the box, which has no name of its own */ pasted?: boolean; /** a note can be made of it */ transcript: boolean; /** what of a document was not read */ left?: Pick<FileText, 'pages' | 'read' | 'blank' | 'cut'> }
export const attached = (f: ChatFile, o: Pick<Attached, 'at' | 'pasted' | 'left'> = {}): Attached => ({ ...f, ...o, id: crypto.randomUUID(), transcript: !IMAGE_MIMES.includes(f.mime) && looksLikeTranscript(f.data) })
/** From here on a pasted transcript goes in as a file: the box takes 50,000 characters, and an hour of talk has more. */
export const LONG_PASTE = 1500

const TEXT = /\.(txt|md|markdown|csv|tsv|json|srt|vtt|log|xml|ya?ml|html?|eml)$/i
const DOCUMENT = /\.(pdf|docx?)$/i
export const isDocument = (f: File): boolean => DOCUMENT_MIMES.includes(f.type) || DOCUMENT.test(f.name)
/** Reads the words of a PDF or Word file; the reason when it cannot. */
export async function readDocument(f: File): Promise<{ file: ChatFile; left?: Attached['left'] } | string> {
  if (f.size > MAX_DOCUMENT_BYTES) return 'bigDocument'
  try {
    const { text, ...left } = await client(chatContract).readFile({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })
    const whole = !left.cut && !left.blank && left.read === left.pages
    return { file: { name: f.name, mime: f.type || 'application/octet-stream', data: text }, ...(whole ? {} : { left }) }
  } catch (e) { return /^chat_file_(password|scanned|old|slow)$/.exec((e as { code?: string }).code ?? '')?.[1] ?? 'broken' }
}
/** Reads a file the way the model gets it; the reason when it cannot. */
export async function readFile(f: File): Promise<ChatFile | 'big' | 'type'> {
  if (f.size > MAX_FILE_BYTES) return 'big'
  const name = f.name || 'image.png'
  if (IMAGE_MIMES.includes(f.type)) {
    const url = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error(name)); r.readAsDataURL(f) })
    return { name, mime: f.type, data: url.slice(url.indexOf(',') + 1) }
  }
  if (!f.type.startsWith('text/') && !TEXT.test(name)) return 'type'
  const data = await f.text()
  return data.includes('\u0000') ? 'type' : { name, mime: f.type || 'text/plain', data }
}

/** Keeps a list at its end while text arrives, until the person scrolls up. */
export function useFollow(box: React.RefObject<HTMLElement | null>, change: unknown): void {
  const [end, setEnd] = useState(true)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const on = () => setEnd(isAtEnd(el, 60))
    el.addEventListener('scroll', on, { passive: true })
    return () => el.removeEventListener('scroll', on)
  }, [box])
  useAtEnd(box, end, change)
}
